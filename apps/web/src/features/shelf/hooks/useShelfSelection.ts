import { useCallback, useMemo } from "react";
import { useAtom, useSetAtom } from "jotai";
import { shelfSelectionAtom } from "@/state/ui";

/**
 * Enters selection mode, with `ids` already chosen (a book's "Select" action
 * starts with that book). Writes only, so callers that merely start selecting
 * (the header's "Select books") do not render again on every toggle.
 */
export function useEnterShelfSelection() {
  const setSelection = useSetAtom(shelfSelectionAtom);
  return useCallback((ids: readonly string[] = []) => setSelection({ active: true, ids: [...ids] }), [setSelection]);
}

/**
 * Shelf multi-select state for batch management. Backed by a single ephemeral
 * atom so the header's "Select books" action (which enters selection) and the shelf
 * surfaces (which toggle and act on it) stay in sync without prop drilling.
 *
 * The selection is of `books`, the library's books: one removed while selected
 * (on another device, say) is no longer counted, acted on or dragged.
 */
export function useShelfSelection(books: readonly { id: string }[]) {
  const [selection, setSelection] = useAtom(shelfSelectionAtom);
  const { active } = selection;
  const ids = useMemo(() => {
    const present = new Set(books.map((book) => book.id));
    return selection.ids.filter((id) => present.has(id));
  }, [books, selection.ids]);

  const selectedIds = useMemo(() => new Set(ids), [ids]);

  const enter = useEnterShelfSelection();
  const exit = useCallback(() => setSelection({ active: false, ids: [] }), [setSelection]);
  const clear = useCallback(() => setSelection((s) => ({ ...s, ids: [] })), [setSelection]);

  const toggle = useCallback(
    (id: string) =>
      setSelection((s) => ({
        ...s,
        ids: s.ids.includes(id) ? s.ids.filter((x) => x !== id) : [...s.ids, id],
      })),
    [setSelection],
  );

  const selectAll = useCallback((allIds: string[]) => setSelection((s) => ({ ...s, ids: allIds })), [setSelection]);

  return { active, ids, selectedIds, enter, exit, clear, toggle, selectAll };
}
