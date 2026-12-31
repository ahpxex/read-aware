/**
 * The plugin action that says what it has to say as soon as words are selected,
 * without being chosen (`glance`). The reader picks one, or none, which is how
 * it starts: the words go to the plugin then, and with it perhaps to an AI
 * service. Device-local, and kept while its plugin is off or gone.
 */
import { atom } from "jotai";
import { localKV, onLocalKVChange } from "@/platform/local-store";
import { actionEnabled, actionVisible } from "../lib/plugin-action-state";
import type { ContributionKey, RegisteredSelectionAction } from "../lib/plugin-types";
import { selectionActionsAtom } from "./contributions";

const STORAGE_KEY = "read-aware-selection-glance";

function readChosen(): string | null {
  try {
    return localKV.getItem(STORAGE_KEY);
  } catch {
    // No store to read from (a test, a preview): nothing was chosen.
    return null;
  }
}

const chosenAtom = atom<string | null>(readChosen());
chosenAtom.onMount = (set) => {
  set(readChosen());
  return onLocalKVChange((key, value) => {
    if (key === STORAGE_KEY) set(value ?? null);
  });
};

/** The actions that can. */
export const glancingActionsAtom = atom<readonly RegisteredSelectionAction[]>((get) =>
  get(selectionActionsAtom).filter((action) => action.glance && actionVisible(action)),
);

/** The one that does; null while none is chosen, or the chosen one is not there or has nothing to do now. */
export const selectionGlanceAtom = atom<RegisteredSelectionAction | null>((get) => {
  const chosen = get(chosenAtom);
  return get(glancingActionsAtom).find((action) => action.key === chosen && actionEnabled(action)) ?? null;
});

export const chooseSelectionGlanceAtom = atom(null, (_get, set, key: ContributionKey | null) => {
  set(chosenAtom, key);
  if (key) localKV.setItem(STORAGE_KEY, key);
  else localKV.removeItem(STORAGE_KEY);
});
