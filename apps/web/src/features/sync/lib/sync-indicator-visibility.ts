/**
 * When the header's sync chip is on screen, as a pure function of time.
 *
 * Sync is usually near-instant: the doorbell starts a cycle for each remote
 * change and most finish in a few hundred milliseconds. Showing every one
 * would make the header flicker, so the chip waits until a cycle has run for
 * `SYNC_INDICATOR_SHOW_DELAY_MS`, and once it appears it stays for at least
 * `SYNC_INDICATOR_MIN_VISIBLE_MS`, so a cycle that ends just after it shows
 * does not blink it away. Errors, idle and disconnected say nothing here; the
 * caller passes only whether a cycle is running.
 *
 * The caller (`useSyncIndicatorVisible`) owns the clock and the timers; this
 * module only decides, which is what lets the rules be tested on a fake clock.
 */

/** How long a cycle must run before the chip appears. */
export const SYNC_INDICATOR_SHOW_DELAY_MS = 600;
/** The shortest time the chip stays once it has appeared. */
export const SYNC_INDICATOR_MIN_VISIBLE_MS = 1_000;

export type SyncIndicatorTimeline = {
  /** When the current uninterrupted run of syncing began; null while not syncing. */
  syncingSince: number | null;
  /** When the chip appeared; null while it is hidden. */
  shownAt: number | null;
};

export const SYNC_INDICATOR_HIDDEN: SyncIndicatorTimeline = { syncingSince: null, shownAt: null };

export type SyncIndicatorDecision = {
  timeline: SyncIndicatorTimeline;
  visible: boolean;
  /**
   * Milliseconds until the answer changes with no new input (the delay runs
   * out, or the minimum visible time does); null when only a change of
   * `syncing` can change it.
   */
  recheckInMs: number | null;
};

export function decideSyncIndicator(
  previous: SyncIndicatorTimeline,
  syncing: boolean,
  now: number,
): SyncIndicatorDecision {
  if (syncing) {
    const syncingSince = previous.syncingSince ?? now;
    // Already showing (a new cycle started while the last one's minimum time
    // ran): it simply stays.
    if (previous.shownAt !== null) {
      return { timeline: { syncingSince, shownAt: previous.shownAt }, visible: true, recheckInMs: null };
    }
    const shownIn = syncingSince + SYNC_INDICATOR_SHOW_DELAY_MS - now;
    if (shownIn <= 0) return { timeline: { syncingSince, shownAt: now }, visible: true, recheckInMs: null };
    return { timeline: { syncingSince, shownAt: null }, visible: false, recheckInMs: shownIn };
  }
  if (previous.shownAt !== null) {
    const hiddenIn = previous.shownAt + SYNC_INDICATOR_MIN_VISIBLE_MS - now;
    if (hiddenIn > 0) {
      return { timeline: { syncingSince: null, shownAt: previous.shownAt }, visible: true, recheckInMs: hiddenIn };
    }
  }
  return { timeline: SYNC_INDICATOR_HIDDEN, visible: false, recheckInMs: null };
}
