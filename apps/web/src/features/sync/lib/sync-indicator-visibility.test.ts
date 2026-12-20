import { describe, expect, test } from "bun:test";
import {
  decideSyncIndicator,
  SYNC_INDICATOR_HIDDEN,
  SYNC_INDICATOR_MIN_VISIBLE_MS,
  SYNC_INDICATOR_SHOW_DELAY_MS,
  type SyncIndicatorTimeline,
} from "./sync-indicator-visibility";

/**
 * Replays `syncing` changes on a fake clock the way the hook does: each input
 * and each requested recheck is one decision. Returns whether the chip shows
 * at every instant asked about.
 */
function replay(changes: Array<[at: number, syncing: boolean]>, probes: number[]): boolean[] {
  let timeline: SyncIndicatorTimeline = SYNC_INDICATOR_HIDDEN;
  let syncing = false;
  let recheckAt: number | null = null;
  let visible = false;
  const pending = [...changes].sort((a, b) => a[0] - b[0]);
  const answers: boolean[] = [];
  const decide = (now: number) => {
    const decision = decideSyncIndicator(timeline, syncing, now);
    timeline = decision.timeline;
    visible = decision.visible;
    recheckAt = decision.recheckInMs === null ? null : now + decision.recheckInMs;
  };
  for (const probe of [...probes].sort((a, b) => a - b)) {
    for (;;) {
      const nextChange = pending[0]?.[0] ?? Number.POSITIVE_INFINITY;
      const nextRecheck = recheckAt ?? Number.POSITIVE_INFINITY;
      const next = Math.min(nextChange, nextRecheck);
      if (next > probe) break;
      if (nextChange <= nextRecheck) syncing = pending.shift()![1];
      decide(next);
    }
    answers.push(visible);
  }
  return answers;
}

describe("the header sync chip", () => {
  test("a cycle shorter than the delay never shows", () => {
    expect(
      replay(
        [
          [0, true],
          [SYNC_INDICATOR_SHOW_DELAY_MS - 1, false],
        ],
        [0, 300, 599, 600, 5_000],
      ),
    ).toEqual([false, false, false, false, false]);
  });

  test("a cycle that runs past the delay shows, and stays while it runs", () => {
    expect(replay([[0, true]], [599, 600, 10_000])).toEqual([false, true, true]);
  });

  test("once shown it stays for the minimum time, even if the cycle ends at once", () => {
    const shown = SYNC_INDICATOR_SHOW_DELAY_MS;
    const gone = shown + SYNC_INDICATOR_MIN_VISIBLE_MS;
    expect(
      replay(
        [
          [0, true],
          [shown + 10, false],
        ],
        [shown, shown + 10, gone - 1, gone],
      ),
    ).toEqual([true, true, true, false]);
  });

  test("a cycle that outlasts the minimum hides the moment it ends", () => {
    expect(
      replay(
        [
          [0, true],
          [5_000, false],
        ],
        [4_999, 5_000],
      ),
    ).toEqual([true, false]);
  });

  test("a new cycle while the chip lingers keeps it, without a second delay", () => {
    const shown = SYNC_INDICATOR_SHOW_DELAY_MS;
    expect(
      replay(
        [
          [0, true],
          [shown + 100, false],
          [shown + 500, true],
          [shown + 5_000, false],
        ],
        [shown + 300, shown + 600, shown + 3_000, shown + 4_999, shown + 5_000],
      ),
    ).toEqual([true, true, true, true, false]);
  });

  test("back-to-back quick cycles each restart the delay, so a run of them stays quiet", () => {
    const changes: Array<[number, boolean]> = [];
    for (let start = 0; start < 5_000; start += 500) changes.push([start, true], [start + 400, false]);
    const probes = Array.from({ length: 50 }, (_, index) => index * 100);
    expect(replay(changes, probes).every((visible) => !visible)).toBe(true);
  });

  test("after it hides, the next cycle waits out the delay again", () => {
    const shown = SYNC_INDICATOR_SHOW_DELAY_MS;
    expect(
      replay(
        [
          [0, true],
          [3_000, false],
          [10_000, true],
        ],
        [3_000, 10_000 + shown - 1, 10_000 + shown],
      ),
    ).toEqual([false, false, true]);
  });

  test("the decision names when to look again, and nothing when only an input can change it", () => {
    const pending = decideSyncIndicator(SYNC_INDICATOR_HIDDEN, true, 1_000);
    expect(pending).toEqual({
      timeline: { syncingSince: 1_000, shownAt: null },
      visible: false,
      recheckInMs: SYNC_INDICATOR_SHOW_DELAY_MS,
    });
    const shown = decideSyncIndicator(pending.timeline, true, 1_000 + SYNC_INDICATOR_SHOW_DELAY_MS);
    expect(shown.recheckInMs).toBeNull();
    const lingering = decideSyncIndicator(shown.timeline, false, 1_000 + SYNC_INDICATOR_SHOW_DELAY_MS + 200);
    expect(lingering).toMatchObject({ visible: true, recheckInMs: SYNC_INDICATOR_MIN_VISIBLE_MS - 200 });
    expect(decideSyncIndicator(SYNC_INDICATOR_HIDDEN, false, 0)).toEqual({
      timeline: SYNC_INDICATOR_HIDDEN,
      visible: false,
      recheckInMs: null,
    });
  });
});
