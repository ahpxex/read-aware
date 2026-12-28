import { useEffect } from "react";

/** Names a question and its answer in a list of them. */
export const EXCHANGE_ATTR = "data-exchange";

/** Space left above the question once it reaches the top. */
const TOP_GAP = 4;

/** The reader taking hold of the list. */
const HOLDS = ["wheel", "touchmove", "pointerdown"];

/**
 * Keeps an answer in view while it is written, in a list that scrolls
 * (`viewport`): the list moves up with it until the question is at its top,
 * and stays there, so the answer is read from its first line and not chased.
 * The reader taking hold of the list ends it.
 */
export function useRevealAnswer(viewport: HTMLElement | null, questionId: string | null) {
  useEffect(() => {
    if (!viewport || !questionId) return;
    const exchange = [...viewport.querySelectorAll(`[${EXCHANGE_ATTR}]`)].find(
      (element) => element.getAttribute(EXCHANGE_ATTR) === questionId,
    );
    if (!exchange) return;
    let held = true;
    const reveal = () => {
      if (!held) return;
      const top = exchange.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      if (top > TOP_GAP) viewport.scrollTop += top - TOP_GAP;
    };
    reveal();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reveal);
    observer?.observe(exchange);
    const release = () => {
      held = false;
      observer?.disconnect();
      for (const type of HOLDS) viewport.removeEventListener(type, release);
    };
    for (const type of HOLDS) viewport.addEventListener(type, release, { passive: true });
    return release;
  }, [viewport, questionId]);
}
