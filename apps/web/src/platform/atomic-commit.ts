import { AppError, type HlcStamp } from "@read-aware/core";
import { actorCause, type DomainActor } from "./domain-actor";
import {
  broadcastDomainEvents,
  followStoreEvents,
  mintEventRows,
  retryStampConflicts,
  type DomainEventDraft,
  type CommitReport,
  type EventRowWire,
} from "./domain-events";
import { commitLocalKVTransaction, localKVEventDrafts } from "./local-store";
import { withPluginDataWrites } from "./plugin-data-access";
import { runDomainWrite } from "./domain-write-gate";
import { isTauri } from "./environment";
import { createLogger } from "./logger";
import { invoke } from "./ipc";

export type AtomicAggregateGuard = { aggregateType: string; aggregateId: string; revision: string };
export type AtomicSettingBytes = { key: string; expected: string | null; value: string | null };
export type AtomicDocumentBytes = { collection: string; id: string; expectedRevision: string | null } & (
  | { kind: "put"; json: string; bookId?: string | null; anchor?: string | null }
  | { kind: "delete" | "check" }
);
export type AtomicDocumentReceipt = { collection: string; id: string; revision: string | null };
export type AtomicCommitReceipt = {
  status: "applied";
  events: CommitReport;
  /** `stamp`: the newest event the group's synced documents became. */
  documents: { status: "applied"; documents: AtomicDocumentReceipt[]; stamp?: HlcStamp }[];
};
type NativeResult = AtomicCommitReceipt | { status: "conflict"; domain: string; index: number };
export type AtomicJournalRecord = {
  id: string;
  metadata: unknown;
  receipt: AtomicCommitReceipt;
  revisions: AtomicAggregateGuard[];
};

/** Host-only wire. Semantic capability owners must authorize every target and
 * build these bytes; neither the Agent nor a Worker receives this interface. */
export type AtomicHostPlan = {
  guards: AtomicAggregateGuard[];
  settingGuards?: AtomicSettingBytes[];
  events: DomainEventDraft[];
  settings: AtomicSettingBytes[];
  documents: { pluginId: string; changes: AtomicDocumentBytes[] }[];
  journal: { id: string; owner: string; metadata: unknown };
};

/** Persisted only in host-owned job checkpoints. Event identities are minted
 * once, so a lost native reply can be retried with byte-identical input. */
export type FrozenAtomicHostPlan = {
  plan: AtomicHostPlan;
  events: EventRowWire[];
};
export async function freezeAtomicHostPlan(plan: AtomicHostPlan, actor: DomainActor): Promise<FrozenAtomicHostPlan> {
  const frozen = structuredClone({ ...plan, events: plan.events.map(({ origin: _, ...event }) => event) });
  return { plan: frozen, events: await mintEventRows(atomicEventDrafts(frozen, actor)) };
}

/** Plan events plus the `preference.changed` events its roaming settings must
 * carry; native commits both with the settings in one transaction. */
function atomicEventDrafts(plan: AtomicHostPlan, actor: DomainActor): DomainEventDraft[] {
  const events = plan.events.map((event) => ({ ...event, origin: actor })) as DomainEventDraft[];
  return [...events, ...localKVEventDrafts(new Map(plan.settings.map((entry) => [entry.key, entry.value])), actor)];
}

export function atomicAggregateRevisions(
  aggregates: { aggregateType: string; aggregateId: string }[],
): Promise<string[]> {
  if (!isTauri()) return Promise.reject(new AppError("plugin/unavailable", "Atomic transactions require desktop"));
  return invoke("atomic_aggregate_revisions", {
    aggregates: aggregates.map((item) => [item.aggregateType, item.aggregateId]),
  });
}
export function atomicReceipt(owner: string, id: string): Promise<AtomicJournalRecord | null> {
  if (!isTauri()) return Promise.reject(new AppError("plugin/unavailable", "Atomic transactions require desktop"));
  return invoke("atomic_receipt_get", { owner, id });
}

export async function commitAtomicHostPlan(
  plan: AtomicHostPlan,
  actor: DomainActor,
  options: {
    signal?: AbortSignal;
    frozenEvents?: FrozenAtomicHostPlan["events"];
    assertAuthorized(): void | Promise<void>;
    /** Publish semantic settings/document notifications only after known success. */
    committed(receipt: AtomicCommitReceipt): void;
  },
): Promise<AtomicCommitReceipt> {
  if (!isTauri()) throw new AppError("plugin/unavailable", "Atomic transactions require desktop");
  actorCause(actor);
  options.signal?.throwIfAborted();
  const frozen = structuredClone({ ...plan, events: plan.events.map(({ origin: _, ...event }) => event) });
  const drafts = atomicEventDrafts(frozen, actor);
  const owners = [
    ...new Set([
      ...frozen.documents.map((group) => group.pluginId),
      ...frozen.settings.flatMap((entry) => /^read-aware-plugin\.([a-z0-9-]+)\.settings$/.exec(entry.key)?.[1] ?? []),
    ]),
  ];
  return withPluginDataWrites(owners, () =>
    runDomainWrite(async () => {
      await options.assertAuthorized();
      let prepared = options.frozenEvents ? structuredClone(options.frozenEvents) : undefined;
      let receipt: AtomicCommitReceipt | undefined;
      const persist = async () => {
        // Prepared rows go out once as they are. When another ReadAware process
        // on this device took one of their stamps, nothing was written and their
        // identities were never used, so the retry mints fresh ones under the
        // same journal identity; its receipt still answers for the whole plan.
        const result = await retryStampConflicts(async () => {
          const events = prepared ?? (await mintEventRows(drafts));
          prepared = undefined;
          options.signal?.throwIfAborted();
          await options.assertAuthorized();
          options.signal?.throwIfAborted();
          return invoke<NativeResult>("atomic_commit", { input: { ...frozen, events } });
        });
        if (result.status === "conflict")
          throw new AppError("transaction/conflict", `Preview changed: ${result.domain}/${result.index}`);
        receipt = result;
      };
      if (frozen.settings.length)
        await commitLocalKVTransaction(
          new Map(frozen.settings.map((entry) => [entry.key, entry.value])),
          persist,
          actor,
        );
      else await persist();
      if (!receipt) throw new AppError("transaction/receipt-missing", "Transaction completed without a receipt");
      // Once native commit succeeds, cancellation cannot pretend it was undone.
      broadcastDomainEvents(drafts);
      for (const group of receipt.documents) followStoreEvents(group.stamp, actor);
      try {
        options.committed(receipt);
      } catch (error) {
        createLogger("atomic-commit").error("Committed transaction observer failed", error);
      }
      return receipt;
    }),
  );
}
