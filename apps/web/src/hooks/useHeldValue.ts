import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * Returns `value`, but keeps each value it shows on screen for at least
 * `minMs` before moving to the next one; only the latest value waiting behind
 * it is kept. A change that arrives after the current value has been up long
 * enough shows immediately.
 *
 * The counterpart to `useDelayedFlag`: that one keeps short-lived states from
 * appearing, this one keeps a quick succession of states from flickering past
 * (a tool that finishes in a few milliseconds still reads as having run).
 */
export function useHeldValue<T>(value: T, minMs: number): T {
  const [shown, setShown] = useState(value);
  const shownAtRef = useRef(0);

  useEffect(() => {
    shownAtRef.current = performance.now();
  }, [shown]);

  // Layout effect: a change that may show at once replaces the stale value
  // before the browser paints it.
  useLayoutEffect(() => {
    if (Object.is(value, shown)) return;
    const remaining = shownAtRef.current + minMs - performance.now();
    if (remaining <= 0) {
      setShown(() => value);
      return;
    }
    const timer = window.setTimeout(() => setShown(() => value), remaining);
    return () => window.clearTimeout(timer);
  }, [value, shown, minMs]);

  return shown;
}
