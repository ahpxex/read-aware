/** The native window's change events that window observation listens to. */
export type WindowEventSource = {
  onResized(handler: () => void): Promise<() => void>;
  onFocusChanged(handler: () => void): Promise<() => void>;
};

/** How often a window that cannot report its own changes is sampled. */
export const WINDOW_POLL_INTERVAL_MS = 1000;

/**
 * Call `changed` whenever the window may have changed state, and return the
 * function that stops watching. Resizing covers maximize and fullscreen; focus
 * covers minimize and restore. Only when those events cannot be registered is
 * the window polled instead (`onUnavailable` hears why): a poll reads the whole
 * window state over IPC, so it never runs beside working events.
 */
export async function watchWindowEvents(
  window: WindowEventSource,
  changed: () => void,
  onUnavailable: (error: unknown) => void,
): Promise<() => void> {
  const stops: Array<() => void> = [];
  try {
    stops.push(await window.onResized(changed));
    stops.push(await window.onFocusChanged(changed));
  } catch (error) {
    for (const stop of stops.splice(0)) stop();
    onUnavailable(error);
    const timer = setInterval(changed, WINDOW_POLL_INTERVAL_MS);
    stops.push(() => clearInterval(timer));
  }
  return () => {
    for (const stop of stops) stop();
  };
}
