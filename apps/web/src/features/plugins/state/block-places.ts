/**
 * Where the reader has plugins' blocks stand: on the app's pages (Settings →
 * Customize, and the shelf's view menu) and, for itself, on every page of a
 * plugin that holds the same parts. A layout preference: device-local, and kept
 * while its plugin is off or gone.
 *
 * Until the reader chooses, a block of a plugin they installed stands at the
 * first of its places, and a built-in plugin's stands nowhere: nobody asked for
 * it. In place of something of ours a block stands only once it is chosen.
 */
import { atom, type Atom, type WritableAtom } from "jotai";
import { PLUGIN_BLOCK_PLACES } from "@read-aware/core";
import { localKV, onLocalKVChange } from "@/platform/local-store";
import type { ContributionKey, PluginBlockPlace, RegisteredBlock } from "../lib/plugin-types";
import { actionEnabled, actionVisible } from "../lib/plugin-action-state";
import { blocksAtom } from "./contributions";
import { installedPluginsAtom } from "./installed-plugins";

const STORAGE_KEY = "read-aware-plugin-blocks";

/** The places a block is put at and taken from; a page is reached from the header, and an `instead` is chosen. */
const STANDING: ReadonlySet<PluginBlockPlace> = new Set(
  PLUGIN_BLOCK_PLACES.filter((place) => place !== "page" && !place.endsWith(":instead")),
);

export const offeredAt = (block: RegisteredBlock, place: PluginBlockPlace): boolean => block.places.includes(place);

/** The places around the books, in the order a block offers them. */
export const placesAroundTheWall = (block: RegisteredBlock): PluginBlockPlace[] =>
  block.places.filter((place) => place.startsWith("shelf.wall:") && STANDING.has(place));

type ChosenPlaces = Readonly<Record<ContributionKey, readonly PluginBlockPlace[]>>;

function readChosen(key: string, raw?: string | null): ChosenPlaces {
  try {
    if (raw === undefined) raw = localKV.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([block, places]) =>
        Array.isArray(places) ? [[block, PLUGIN_BLOCK_PLACES.filter((place) => places.includes(place))]] : [],
      ),
    );
  } catch {
    // A malformed value chooses nothing, as before the first choice.
    return {};
  }
}

/** Every block plugins offer now, in its state at this moment. */
export const offeredBlocksAtom = atom<readonly RegisteredBlock[]>((get) =>
  get(blocksAtom).filter((block) => actionVisible(block) && actionEnabled(block)),
);

export type PlacedBlock = {
  block: RegisteredBlock;
  /** Where it stands now; never a place it does not offer. */
  places: readonly PluginBlockPlace[];
};

type BlockPlaces = {
  /** Every block that can stand somewhere, and where each stands. */
  placed: Atom<readonly PlacedBlock[]>;
  /** Have a block stand at a place, or no longer. Its other places stay as they are. */
  place: WritableAtom<null, [{ block: RegisteredBlock; place: PluginBlockPlace; shown: boolean }], void>;
};

function createBlockPlaces(key: string): BlockPlaces {
  const chosen = atom<ChosenPlaces>(readChosen(key));
  chosen.onMount = (set) => {
    set(readChosen(key));
    return onLocalKVChange((changed, value) => {
      if (changed === key) set(readChosen(key, value));
    });
  };
  const placed = atom<readonly PlacedBlock[]>((get) => {
    const choices = get(chosen);
    const builtin = new Set(
      get(installedPluginsAtom)
        .filter((plugin) => plugin.builtin)
        .map(({ manifest }) => manifest.id),
    );
    return get(offeredBlocksAtom).flatMap((block) => {
      const offered = block.places.filter((place) => STANDING.has(place));
      if (offered.length === 0) return [];
      const first = builtin.has(block.pluginId) ? [] : block.places.slice(0, 1);
      const places = choices[block.key] ?? first;
      return [{ block, places: offered.filter((place) => places.includes(place)) }];
    });
  });
  const place: BlockPlaces["place"] = atom(null, (get, set, { block, place: where, shown }) => {
    const now = get(placed).find((entry) => entry.block.key === block.key)?.places ?? [];
    const next: ChosenPlaces = {
      ...get(chosen),
      [block.key]: PLUGIN_BLOCK_PLACES.filter((other) => (other === where ? shown : now.includes(other))),
    };
    set(chosen, next);
    localKV.setItem(key, JSON.stringify(next));
  });
  return { placed, place };
}

const ours = createBlockPlaces(STORAGE_KEY);
const pages = new Map<string, BlockPlaces>();

/** Where blocks stand on a page: a plugin's page keeps its own, all of the app's pages share one. */
export function blockPlaces(page: string): BlockPlaces {
  if (!page.startsWith("plugin:")) return ours;
  let places = pages.get(page);
  if (!places) {
    places = createBlockPlaces(`${STORAGE_KEY}:${page}`);
    pages.set(page, places);
  }
  return places;
}

export const placedBlocksAtom = ours.placed;
export const placeBlockAtom = ours.place;

// ─── In place of the library page ────────────────────────────────────────────

const INSTEAD_KEY = "read-aware-shelf-page";

function readInstead(raw?: string | null): ContributionKey | null {
  try {
    return (raw === undefined ? localKV.getItem(INSTEAD_KEY) : raw) || null;
  } catch {
    // Nothing that can be read: the library page is ours.
    return null;
  }
}

const insteadBaseAtom = atom<ContributionKey | null>(readInstead());
insteadBaseAtom.onMount = (set) => {
  set(readInstead());
  return onLocalKVChange((key, value) => {
    if (key === INSTEAD_KEY) set(readInstead(value));
  });
};

/** The block the reader chose for the library page (its key), or null for ours. Kept while its plugin is not running. */
export const shelfInsteadAtom = atom(
  (get) => get(insteadBaseAtom),
  (_get, set, next: ContributionKey | null) => {
    set(insteadBaseAtom, next);
    if (next) localKV.setItem(INSTEAD_KEY, next);
    else localKV.removeItem(INSTEAD_KEY);
  },
);
