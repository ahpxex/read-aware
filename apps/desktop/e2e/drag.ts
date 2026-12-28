/**
 * Dragging a book over the shelf. The system runs a drag and no test may move
 * the user's mouse, so the page gets the events a drag sends it, with one
 * DataTransfer from the pick-up to the drop.
 */
import type { Locator } from "@ahpx/understudy";

type DragPage = { __e2eDrag?: DataTransfer };

/** Picks an element up; the drop targets show from here on. */
export async function pickUp(source: Locator): Promise<void> {
  await source.evaluate((element) => {
    const dataTransfer = new DataTransfer();
    (globalThis as unknown as DragPage).__e2eDrag = dataTransfer;
    element.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));
  });
}

/** Drops what was picked up on an element, and ends the drag at the element it began on, if that is still there. */
export async function dropOn(target: Locator, source: Locator): Promise<void> {
  await target.evaluate((element) => {
    const page = globalThis as unknown as DragPage;
    const dataTransfer = page.__e2eDrag;
    for (const type of ["dragenter", "dragover", "drop"]) {
      element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    }
  });
  await letGo(source);
}

/** Lets go of what was picked up, over nothing. */
export async function letGo(source: Locator): Promise<void> {
  if ((await source.count()) > 0) {
    await source.evaluate((element) => {
      const dataTransfer = (globalThis as unknown as DragPage).__e2eDrag;
      element.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer }));
    });
  }
}
