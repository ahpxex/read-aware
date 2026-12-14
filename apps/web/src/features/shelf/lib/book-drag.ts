/**
 * Internal shelf drag protocol. Book cards start HTML5 drags carrying their
 * book ids under a custom MIME type so drop targets (collection tiles, the
 * drag action dock) can tell an in-app book drag apart from an OS file drop —
 * and so the window-level import listener can ignore it (WebKit tags a native
 * image drag with "Files" too, which used to summon the import overlay).
 */
export const BOOK_DRAG_TYPE = "application/x-readaware-books";

export function setBookDragPayload(dataTransfer: DataTransfer, ids: string[]): void {
  dataTransfer.setData(BOOK_DRAG_TYPE, JSON.stringify(ids));
}

/** Type membership is readable during dragover; the payload itself only on drop. */
export function dragCarriesBooks(dataTransfer: DataTransfer | null): boolean {
  return dataTransfer?.types.includes(BOOK_DRAG_TYPE) ?? false;
}

export function readBookDragPayload(dataTransfer: DataTransfer | null): string[] {
  const raw = dataTransfer?.getData(BOOK_DRAG_TYPE);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    // The payload can only come from this app's own dragstart; a malformed
    // one means the drag carries nothing actionable.
    return [];
  }
}

/**
 * The members of the collection a book drag dropped on another book creates:
 * the target first, then the dragged books. Null when the target is itself
 * among the dragged books (a book or a selection dropped on its own member),
 * or nothing was dragged — such a drop does nothing.
 */
export function mergeDropMembers(targetId: string, draggedIds: readonly string[]): string[] | null {
  if (draggedIds.length === 0 || draggedIds.includes(targetId)) return null;
  return [targetId, ...new Set(draggedIds)];
}
