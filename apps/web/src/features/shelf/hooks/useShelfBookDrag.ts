import { useEffect, useState } from "react";
import { useStore } from "jotai";
import { dragCarriesBooks, readBookDragPayload } from "../lib/book-drag";
import { draggedBookIdsAtom } from "../state/book-drag";

/**
 * Whether an in-app book drag is in flight — drives the shelf's drag action
 * dock — and the record of which books it carries (`draggedBookIdsAtom`) that
 * drop targets consult. Listens at the window so drags started by any card are
 * seen. The ids are recorded at once (nothing subscribes to them), but the flip
 * to active is deferred a tick because mutating the DOM under the dragged
 * element during `dragstart` aborts the drag in WebKit.
 */
export function useShelfBookDrag(): boolean {
  const store = useStore();
  const [active, setActive] = useState(false);

  useEffect(() => {
    let timer = 0;
    function onDragStart(event: DragEvent) {
      if (!dragCarriesBooks(event.dataTransfer)) return;
      // dragstart is the one event whose payload is readable before drop.
      store.set(draggedBookIdsAtom, readBookDragPayload(event.dataTransfer));
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setActive(true), 0);
    }
    // dragend fires on the source card after every outcome (drop or cancel),
    // window drop covers the source unmounting mid-drag. A target's own drop
    // handler runs first, while the ids are still recorded.
    function onDragEnd() {
      window.clearTimeout(timer);
      store.set(draggedBookIdsAtom, null);
      setActive(false);
    }
    window.addEventListener("dragstart", onDragStart);
    window.addEventListener("dragend", onDragEnd);
    window.addEventListener("drop", onDragEnd);
    return () => {
      window.clearTimeout(timer);
      store.set(draggedBookIdsAtom, null);
      window.removeEventListener("dragstart", onDragStart);
      window.removeEventListener("dragend", onDragEnd);
      window.removeEventListener("drop", onDragEnd);
    };
  }, [store]);

  return active;
}
