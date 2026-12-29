/**
 * The page that follows a book's last one.
 *
 * It is one more page as far as turning goes: turning on from the last page
 * comes to it, turning back leaves it for the last page, which the engine
 * never left, and a jump into the book leaves it for the place jumped to.
 * The engine alone knows when a turn found nothing left (its `edge` event), so
 * nothing here, nor in what turns the page, works out where the book ends.
 *
 * A plain store rather than React state: page turns, engine events and the
 * reading session ask and move it between renders.
 */
/** `leaving`: no longer the page shown, fading off the one that is. */
export type BookEndState = "away" | "open" | "leaving";

export type BookEnd = {
  state(): BookEndState;
  isOpen(): boolean;
  open(): void;
  leave(): void;
  /** The fade is over. */
  settled(): void;
  /** Gone at once: the reading it belonged to is over. */
  reset(): void;
  subscribe(listener: () => void): () => void;
};

export function createBookEnd(): BookEnd {
  let state: BookEndState = "away";
  const listeners = new Set<() => void>();
  const become = (next: BookEndState) => {
    if (state === next) return;
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    state: () => state,
    isOpen: () => state === "open",
    open: () => become("open"),
    leave: () => {
      if (state === "open") become("leaving");
    },
    settled: () => {
      if (state === "leaving") become("away");
    },
    reset: () => become("away"),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
