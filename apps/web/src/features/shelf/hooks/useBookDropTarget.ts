import { useRef, useState, type DragEvent } from "react";
import { useStore } from "jotai";
import { dragCarriesBooks, readBookDragPayload } from "../lib/book-drag";
import { draggedBookIdsAtom } from "../state/book-drag";

export type BookDropProps = {
  onDragEnter?: (event: DragEvent) => void;
  onDragOver?: (event: DragEvent) => void;
  onDragLeave?: (event: DragEvent) => void;
  onDrop?: (event: DragEvent) => void;
};

/**
 * Makes an element a drop target for in-app book drags (collection tiles, the
 * drag dock's zones, book cards). `over` drives the target's highlight. Enter
 * and leave fire per DOM node crossed, so a depth counter nets them out and the
 * highlight survives moving across the target's children.
 *
 * `accepts` decides from the dragged ids whether this target takes the drag;
 * a refused drag gets no highlight and no drop. Without `onDropBooks` the
 * element is not a target at all.
 */
export function useBookDropTarget(
  onDropBooks: ((ids: string[]) => void) | undefined,
  accepts?: (draggedIds: readonly string[]) => boolean,
): { over: boolean; dropProps: BookDropProps } {
  const store = useStore();
  const [over, setOver] = useState(false);
  const depth = useRef(0);

  if (!onDropBooks) return { over: false, dropProps: {} };

  function takes(event: DragEvent): boolean {
    if (!dragCarriesBooks(event.dataTransfer)) return false;
    if (!accepts) return true;
    // The ids are recorded at dragstart; a drag the shelf did not see start
    // is judged on drop, from its payload.
    const dragged = store.get(draggedBookIdsAtom);
    return dragged === null || accepts(dragged);
  }

  return {
    over,
    dropProps: {
      onDragEnter: (event) => {
        if (!takes(event)) return;
        event.preventDefault();
        depth.current += 1;
        setOver(true);
      },
      onDragOver: (event) => {
        if (!takes(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      },
      onDragLeave: (event) => {
        if (!takes(event)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      },
      onDrop: (event) => {
        if (!takes(event)) return;
        event.preventDefault();
        depth.current = 0;
        setOver(false);
        const ids = readBookDragPayload(event.dataTransfer);
        if (ids.length > 0 && (!accepts || accepts(ids))) onDropBooks(ids);
      },
    },
  };
}
