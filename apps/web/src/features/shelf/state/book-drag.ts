import { atom } from "jotai";

/**
 * Ids carried by the in-app book drag in flight, or null when none is. The
 * payload itself is unreadable until `drop`, so drop targets read this during
 * dragenter/dragover to tell whether they are part of the drag (a book can't
 * be dropped on itself). Set synchronously at `dragstart`; readers take it from
 * the store inside their handlers and never subscribe, so setting it renders
 * nothing under the dragged element (which would abort the drag in WebKit).
 */
export const draggedBookIdsAtom = atom<readonly string[] | null>(null);
