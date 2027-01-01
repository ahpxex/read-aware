import { useInsertionEffect, useLayoutEffect, useRef } from "react";

/**
 * Runs once the component is really gone. The app keeps pages it has left
 * (`Activity`), and React ends every effect of a page it puts away as if it had
 * been unmounted; only an insertion effect outlives that. What the reader comes
 * back to is let go here, and not in the cleanup of an effect. It runs just
 * after the commit, when state may be set again.
 */
export function useUnmount(leave: () => void): void {
  const latest = useRef(leave);
  useLayoutEffect(() => {
    latest.current = leave;
  });
  useInsertionEffect(() => () => queueMicrotask(() => latest.current()), []);
}
