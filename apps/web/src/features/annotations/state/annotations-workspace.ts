import { atom } from "jotai";
import type { MarksFilter } from "@/features/reader/runtime";

/**
 * What the highlights & notes page is showing. Held above the page, for the
 * session only, so opening a passage in the reader and coming back returns to
 * the same book, filter and search rather than to every book's marks.
 */
export const annotationsWorkspaceBookAtom = atom<string | null>(null);
export const annotationsWorkspaceFilterAtom = atom<MarksFilter>("all");
export const annotationsWorkspaceQueryAtom = atom("");

const searchOpenedAtom = atom(false);
/**
 * Whether the search that a phone's header opens for the page shows its field:
 * opened from there, or searching already. Putting it away clears the search.
 */
export const annotationsSearchOpenAtom = atom(
  (get) => get(searchOpenedAtom) || get(annotationsWorkspaceQueryAtom) !== "",
  (_get, set, open: boolean) => {
    set(searchOpenedAtom, open);
    if (!open) set(annotationsWorkspaceQueryAtom, "");
  },
);
/** The page is left: an opened search with nothing in it does not wait for its return. */
export const settleAnnotationsSearchAtom = atom(null, (get, set) => {
  set(searchOpenedAtom, get(annotationsWorkspaceQueryAtom) !== "");
});
