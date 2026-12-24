/**
 * Where a phone's bars sit: at the bottom (the default, within thumb reach) or
 * at the top. The app's primary navigation is a bar of icons under the page or
 * a row of words in the header; the reader's actions are a toolbar under the
 * page or a row under the top bar, like a Kindle's. Device-local: a layout
 * preference of this screen.
 */
import { atom, getDefaultStore } from "jotai";
import { atomWithLazy } from "jotai/utils";
import { localKV, onLocalKVChange } from "@/platform/local-store";

export type BarPlacement = "bottom" | "top";

export const READER_TOOLBAR_PLACEMENT_KEY = "read-aware-reader-toolbar-placement";
export const PRIMARY_NAV_PLACEMENT_KEY = "read-aware-primary-nav-placement";

function placementAtom(storageKey: string) {
  const read = (): BarPlacement => (localKV.getItem(storageKey) === "top" ? "top" : "bottom");
  // Read on first use, not at import: importing the menus feature must not touch storage.
  const base = atomWithLazy<BarPlacement>(read);
  onLocalKVChange((key) => {
    if (key === storageKey) getDefaultStore().set(base, read());
  });
  return atom(
    (get) => get(base),
    (_get, set, next: BarPlacement) => {
      set(base, next);
      localKV.setItem(storageKey, next);
    },
  );
}

export const readerToolbarPlacementAtom = placementAtom(READER_TOOLBAR_PLACEMENT_KEY);
export const primaryNavPlacementAtom = placementAtom(PRIMARY_NAV_PLACEMENT_KEY);
