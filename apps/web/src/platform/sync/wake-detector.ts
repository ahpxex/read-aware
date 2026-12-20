/**
 * Notice that the machine slept. No ReadAware shell reports sleep and wake to
 * the webview, and none of the web events the scheduler already hears is
 * reliable after a wake: a window that was focused before sleeping gets no
 * `focus`, and `online` fires only if the network visibly went away.
 *
 * The signal used instead: the wall clock (`Date.now`) keeps counting through
 * sleep, while the monotonic clock behind `performance.now` stops on macOS,
 * iOS, Linux and Android (mach_absolute_time / CLOCK_MONOTONIC). A check that
 * finds the wall clock far ahead of the monotonic one slept in between.
 * Throttled or delayed timers advance both clocks alike, so a minimized
 * window's slow timers never read as sleep. Where the monotonic clock counts
 * sleep too (it does on some Windows hosts), nothing fires; the scheduler's
 * other signals (`online`, the doorbell's own retries) still recover there,
 * just later. A wall-clock jump (NTP, the user setting the time) reads as a
 * wake as well, which costs one extra sync round.
 */

/** How often the clocks are compared while the app runs. */
export const WAKE_CHECK_INTERVAL_MS = 15_000;
/** Divergence between the clocks that counts as having slept. */
export const WAKE_THRESHOLD_MS = 30_000;

/** Milliseconds the machine slept between two readings, or 0 when it did not. */
export function sleptBetween(
  previous: { wallMs: number; monotonicMs: number },
  current: { wallMs: number; monotonicMs: number },
  thresholdMs = WAKE_THRESHOLD_MS,
): number {
  const gap = current.wallMs - previous.wallMs - (current.monotonicMs - previous.monotonicMs);
  return gap > thresholdMs ? gap : 0;
}

/** Call `onWake` after each sleep; returns the disposer. */
export function watchForWake(onWake: (sleptMs: number) => void): () => void {
  const read = () => ({ wallMs: Date.now(), monotonicMs: performance.now() });
  let last = read();
  let timer: number | null = null;
  const check = () => {
    const now = read();
    const slept = sleptBetween(last, now);
    last = now;
    timer = window.setTimeout(check, WAKE_CHECK_INTERVAL_MS);
    if (slept > 0) onWake(slept);
  };
  timer = window.setTimeout(check, WAKE_CHECK_INTERVAL_MS);
  return () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
}
