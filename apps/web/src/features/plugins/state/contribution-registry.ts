import { atom, getDefaultStore, type PrimitiveAtom } from "jotai";
import { createLogger } from "@/platform/logger";
import type { ContributionId } from "@read-aware/core";
import type { ContributionKey } from "../lib/plugin-types";
import { publishContributionChange, undoContributionReplacement } from "./contribution-activation";
import {
  causalActor,
  copyEventCause,
  mergeEventCauses,
  stampEventCause,
  type DomainActor,
} from "@/platform/domain-actor";

export type ContributionIdentity = {
  key: ContributionKey;
  pluginId: string;
};

export type ContributionPoint = ContributionId;

export type ContributionRegistration = { dispose(source?: DomainActor): void; isCurrent(): boolean };

export type ContributionSnapshot = {
  point: ContributionPoint;
  key: ContributionKey;
  pluginId: string;
};

export type ContributionRegistry<T extends ContributionIdentity> = {
  readonly point: ContributionPoint;
  readonly atom: PrimitiveAtom<T[]>;
  register(item: T, source?: DomainActor): ContributionRegistration;
  list(): T[];
  find(predicate: (item: T) => boolean): T | null;
  update(key: ContributionKey, update: (item: T) => T, source?: DomainActor): T | null;
};

type InspectableRegistry = {
  point: ContributionPoint;
  list(): ContributionIdentity[];
};

const registries = new Map<ContributionPoint, InspectableRegistry>();
const listeners = new Set<(source: object) => void>();
const log = createLogger("contribution-registry");

type ContributionSelection<T> = {
  getSnapshot(): { value: T | null };
  subscribe(listener: () => void): () => void;
};
const selectors = new WeakMap<object, (key: ContributionKey) => ContributionSelection<ContributionIdentity>>();
// A consumer may retain only the snapshot (e.g. a mode descriptor). Keep its
// selector alive for that lifetime without retaining unmounted consumers.
const selectionOwners = new WeakMap<object, object>();

/** Host-only selected registration, including its removal source. The cache is
 * updated at publication, so React batching cannot replace an active font's
 * retirement with a later, unrelated registration's cause. */
export function selectContribution<T extends ContributionIdentity>(
  entries: PrimitiveAtom<T[]>,
  key: ContributionKey,
): ContributionSelection<T> {
  const select = selectors.get(entries);
  if (!select) throw new Error("Unknown contribution registry");
  return select(key) as ContributionSelection<T>;
}

/** Registry changes only; observers never receive provider objects or callbacks. */
export function subscribeContributions(listener: (source: object) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function validateIdentity(item: ContributionIdentity): void {
  const pluginId = String(item.pluginId).trim();
  if (!pluginId || !String(item.key).startsWith(`${pluginId}:`)) {
    throw new Error(`contribution key must be owned by plugin "${pluginId}"`);
  }
}

/**
 * `entries` with `item` in its place: plugins in the order of their ids, each
 * with its entries as it registered them. Plugins start side by side, so by the
 * order of registration menus would be in another order after every start.
 */
function placed<T extends ContributionIdentity>(entries: T[], item: T): T[] {
  const next = entries.findIndex((entry) => entry.pluginId > item.pluginId);
  return next < 0 ? [...entries, item] : entries.toSpliced(next, 0, item);
}

/** Shared ownership, replacement, disposal, and inspection for every point. */
export function createContributionRegistry<T extends ContributionIdentity>(
  point: ContributionPoint,
  options: { catalog?: boolean } = {},
): ContributionRegistry<T> {
  const catalog = options.catalog !== false;
  if (catalog && registries.has(point)) {
    throw new Error(`contribution point is already registered: ${point}`);
  }
  const entriesAtom = atom<T[]>([]);
  const store = getDefaultStore();
  const owners = new Map<ContributionKey, { disposed: boolean }>();
  let publishedOwners = new Map<ContributionKey, object>();
  let entries: T[] = [];
  const pending = new Map<object, object>();
  let publishedSources = new Map<ContributionKey, object>();
  type Selection = ContributionSelection<T> & {
    update(value: T | null, owner: object | undefined, source: object): void;
    notify(): void;
  };
  const selections = new Map<ContributionKey, WeakRef<Selection>>();
  selectors.set(entriesAtom, (key) => {
    const existing = selections.get(key)?.deref();
    if (existing) return existing;
    let owner = publishedOwners.get(key);
    let snapshot = copyEventCause(publishedSources.get(key) ?? stampEventCause({}), {
      value: store.get(entriesAtom).find((item) => item.key === key) ?? null,
    });
    const listeners = new Set<() => void>();
    const selection: Selection = {
      getSnapshot: () => snapshot,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      update: (value, nextOwner, source) => {
        if (snapshot.value === value && owner === nextOwner) return;
        owner = nextOwner;
        snapshot = copyEventCause(source, { value });
        selectionOwners.set(snapshot, selection);
      },
      notify: () => {
        const current = snapshot;
        for (const listener of [...listeners]) {
          if (snapshot !== current) break;
          try {
            listener();
          } catch (error) {
            log.warn("Selected contribution observer failed", error);
          }
        }
      },
    };
    selectionOwners.set(snapshot, selection);
    selections.set(key, new WeakRef(selection));
    return selection;
  });
  const publish = () =>
    publishContributionChange(entriesAtom, () => {
      const published = store.get(entriesAtom);
      const before = new Map(published.map((item) => [item.key, item]));
      const sources: object[] = [];
      const changedSources = new Map<ContributionKey, object>();
      for (const item of entries) {
        if (before.get(item.key) !== item || publishedOwners.get(item.key) !== owners.get(item.key)) {
          const source = pending.get(owners.get(item.key)!);
          if (source) {
            sources.push(source);
            changedSources.set(item.key, source);
          }
        }
        before.delete(item.key);
      }
      for (const key of before.keys()) {
        const source = pending.get(publishedOwners.get(key)!);
        if (source) {
          sources.push(source);
          changedSources.set(key, source);
        }
      }
      const changed =
        published.length !== entries.length ||
        published.some(
          (item, index) => item !== entries[index] || publishedOwners.get(item.key) !== owners.get(item.key),
        );
      // Only owners visible in the final delta contribute causes. A failed
      // nested registration cannot add a fresh branch to a successful parent.
      const snapshot = mergeEventCauses(sources, [...entries]);
      publishedSources = new Map(
        entries.map((item) => [item.key, changedSources.get(item.key) ?? publishedSources.get(item.key) ?? snapshot]),
      );
      const selected: Selection[] = [];
      for (const [key, reference] of selections) {
        const selection = reference.deref();
        if (!selection) {
          selections.delete(key);
          continue;
        }
        const source = changedSources.get(key);
        if (source) {
          selection.update(entries.find((item) => item.key === key) ?? null, owners.get(key), source);
          selected.push(selection);
        }
      }
      pending.clear();
      publishedOwners = new Map(owners);
      if (changed) store.set(entriesAtom, snapshot);
      for (const selection of selected) selection.notify();
    });
  const change = (owner: object, source: DomainActor) => {
    pending.set(owner, stampEventCause({}, source));
    publish();
  };
  const registry: ContributionRegistry<T> = {
    point,
    atom: entriesAtom,
    register(item, source = "system") {
      validateIdentity(item);
      const origin = causalActor(source);
      const owner = { disposed: false };
      const previousOwner = owners.get(item.key);
      const previousIndex = entries.findIndex((entry) => entry.key === item.key);
      const previous = entries[previousIndex];
      undoContributionReplacement(() => {
        // Disposal is irreversible: never resurrect an explicitly retired owner.
        if (owners.has(item.key) && owners.get(item.key) !== owner) return;
        pending.delete(owner);
        owners.delete(item.key);
        entries = entries.filter((entry) => entry.key !== item.key);
        if (previous && previousOwner && !previousOwner.disposed) {
          owners.set(item.key, previousOwner);
          entries.splice(Math.min(previousIndex, entries.length), 0, previous);
        }
        publish();
      });
      owners.set(item.key, owner);
      entries = placed(
        entries.filter((entry) => entry.key !== item.key),
        item,
      );
      change(owner, origin);
      return {
        isCurrent: () => !owner.disposed && owners.get(item.key) === owner,
        dispose: (source = origin) => {
          if (owner.disposed) return;
          const retirement = causalActor(source);
          owner.disposed = true;
          if (owners.get(item.key) !== owner) {
            change(owner, retirement);
            return;
          }
          owners.delete(item.key);
          entries = entries.filter((entry) => entry.key !== item.key);
          change(owner, retirement);
        },
      };
    },
    list: () => entries,
    find: (predicate) => entries.find(predicate) ?? null,
    update: (key, update, source = "system") => {
      const origin = causalActor(source),
        previous = entries;
      let updated: T | null = null;
      entries = entries.map((entry) => {
        if (entry.key !== key) return entry;
        updated = update(entry);
        if (updated.key !== entry.key || updated.pluginId !== entry.pluginId) {
          throw new Error("Contribution updates cannot transfer registration ownership");
        }
        return updated;
      });
      if (entries.some((entry, index) => entry !== previous[index])) change(owners.get(key)!, origin);
      return updated;
    },
  };
  if (catalog) {
    registries.set(point, { point, list: () => registry.list() });
    store.sub(entriesAtom, () => {
      const source = store.get(entriesAtom);
      for (const notify of [...listeners]) {
        if (store.get(entriesAtom) !== source) break;
        try {
          notify(source);
        } catch (error) {
          log.warn("Contribution observer failed", error);
        }
      }
    });
  }
  return registry;
}

export function inspectContributions(pluginId?: string): ContributionSnapshot[] {
  return [...registries.values()].flatMap((registry) =>
    registry
      .list()
      .filter((entry) => !pluginId || entry.pluginId === pluginId)
      .map((entry) => ({
        point: registry.point,
        key: entry.key,
        pluginId: entry.pluginId,
      })),
  );
}
