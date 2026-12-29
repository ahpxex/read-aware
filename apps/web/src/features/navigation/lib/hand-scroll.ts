/**
 * How long a page stands before it counts as at rest: longer than the gaps
 * inside one scroll (a finger taking hold again). The strips of a scrolled
 * book come back after as long (reader's `SCROLL_REST_MS`).
 */
export const HAND_SCROLL_REST_MS = 400;

/**
 * Tells `changed` when the reader starts to scroll anything in `content` up or
 * down, and when it has come to rest: the finger gone, and its momentum spent.
 *
 * Only a hand's scrolling counts. A shelf put back where it was, or settling as
 * its rows are measured, moves without one. Returns what stops the watching.
 */
export function watchHandScroll(content: HTMLElement, changed: (scrolling: boolean) => void): () => void {
  let scrolling = false;
  /** A finger is on the page. */
  let held = false;
  /** What moves now is the hand's doing. */
  let byHand = false;
  let rest: ReturnType<typeof setTimeout> | undefined;

  const publish = (next: boolean) => {
    if (next === scrolling) return;
    scrolling = next;
    changed(next);
  };
  const settle = () => {
    // A finger that stands still has not let go.
    if (held) return;
    byHand = false;
    publish(false);
  };
  const waitForRest = () => {
    clearTimeout(rest);
    rest = setTimeout(settle, HAND_SCROLL_REST_MS);
  };

  // Scroll events do not bubble, but they are captured on the way down.
  const options = { capture: true, passive: true };
  const undo: (() => void)[] = [];
  const on = <K extends keyof HTMLElementEventMap>(types: K[], listener: (event: HTMLElementEventMap[K]) => void) => {
    for (const type of types) {
      content.addEventListener(type, listener, options);
      undo.push(() => content.removeEventListener(type, listener, options));
    }
  };

  let touched: EventTarget | null = null;
  const release = (event: Event) => {
    held = (event as TouchEvent).touches.length > 0;
    if (scrolling) waitForRest();
  };
  const follow = (target: EventTarget | null) => {
    for (const type of ["touchend", "touchcancel"]) {
      touched?.removeEventListener(type, release);
      target?.addEventListener(type, release);
    }
    touched = target;
  };
  on(["touchstart"], ({ target }) => {
    held = true;
    // A tap moves nothing itself, whatever it opens.
    if (!scrolling) byHand = false;
    // Its end is heard on the touched element: a long shelf takes covers that
    // have left the screen out of the page, and their touch ends there all the
    // same. Android cancels a touch once it scrolls with it; from then on, the
    // scrolling tells.
    follow(target);
  });
  on(["touchmove", "wheel", "keydown"], () => {
    byHand = true;
  });
  on(["scroll"], ({ target }) => {
    if (!byHand || !(target instanceof Element)) return;
    // A row that runs sideways.
    if (target.scrollHeight <= target.clientHeight) return;
    publish(true);
    waitForRest();
  });

  return () => {
    for (const off of undo) off();
    follow(null);
    clearTimeout(rest);
    publish(false);
  };
}
