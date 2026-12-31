/** Where the reader pinned plugins' buttons (docs/plugins/plugin-system.md §7). Theirs, not the plugins'. */
import { atom } from "jotai";
import { localKV } from "@/platform/local-store";
import type { ContributionKey } from "../lib/plugin-types";

export type PluginPlacement = {
  shelfHeader: ContributionKey[];
  readerHeader: ContributionKey[];
  selection: ContributionKey[];
};

const PLACEMENT_KEY = "read-aware-plugin-placement";

const EMPTY_PLACEMENT: PluginPlacement = { shelfHeader: [], readerHeader: [], selection: [] };

function readPlacement(): PluginPlacement {
  try {
    const raw = localKV.getItem(PLACEMENT_KEY);
    if (!raw) return EMPTY_PLACEMENT;
    const parsed = JSON.parse(raw) as Partial<PluginPlacement>;
    return {
      shelfHeader: Array.isArray(parsed.shelfHeader) ? parsed.shelfHeader : [],
      readerHeader: Array.isArray(parsed.readerHeader) ? parsed.readerHeader : [],
      selection: Array.isArray(parsed.selection) ? parsed.selection : [],
    };
  } catch {
    return EMPTY_PLACEMENT;
  }
}

const placementBaseAtom = atom<PluginPlacement>(readPlacement());

/** Pinned contribution keys per surface; persisted app-side, never plugin-side. */
export const pluginPlacementAtom = atom(
  (get) => get(placementBaseAtom),
  (_get, set, next: PluginPlacement) => {
    set(placementBaseAtom, next);
    localKV.setItem(PLACEMENT_KEY, JSON.stringify(next));
  },
);
