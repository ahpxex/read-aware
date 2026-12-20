/**
 * Hybrid logical clock.
 *
 * Every event carries one of these stamps, and the log is ordered by them — so
 * a duplicate stamp is not a cosmetic problem: `domain_events` has a UNIQUE
 * index on (wall, counter, device), and two events colliding means the second
 * is silently dropped on insert.
 *
 * Two things can produce a collision, and the clock defends against both:
 *   - **A wall clock going backwards** (NTP correction, a timezone-confused VM,
 *     the user setting the date). Time never moves backwards here; a lower
 *     reading just advances the counter instead.
 *   - **A restart.** The counter starts at zero in memory, so after a crash the
 *     next session could re-mint stamps this device already persisted. It
 *     reseeds past the highest stored stamp at boot (`seed`).
 *
 * A clock that follows every stamp it sees can also be dragged: one device
 * whose date is set years ahead would pull every peer's later writes along
 * with it, for good. So a remote stamp more than `MAX_CLOCK_DRIFT_MS` past
 * both this device's wall clock and the clock's own logical time is not
 * adopted (`observe` returns false). The store applies the same bound to the
 * event itself: it waits in the log until its time comes (crates/store
 * `storage/dormant.rs`, docs/architecture/sync-engine.md).
 *
 * Pure and dependency-free so it can be tested directly, which is the point:
 * this is the kind of logic that looks obviously correct and is not.
 */
import type { HlcStamp } from "@read-aware/core";

/**
 * How far past every clock this device trusts a remote stamp may be and still
 * be adopted: a day, far beyond honest clock skew or a long offline stretch
 * on a peer whose clock is right, and short enough that a wrongly set clock
 * cannot carry the library far into the future. Mirrors `MAX_CLOCK_DRIFT_MS`
 * in crates/store `storage/dormant.rs`.
 */
export const MAX_CLOCK_DRIFT_MS = 24 * 60 * 60 * 1000;

export type HlcClock = {
  /**
   * Move past everything already persisted. Called at boot with the highest
   * stamp in the local log; safe to call more than once.
   */
  seed(wallMs: number | null | undefined, counter: number | null | undefined): void;
  /**
   * Merge a stamp another device minted — the HLC "receive" rule. Called for
   * every event pulled during sync, BEFORE it is appended locally: a device
   * whose wall clock lags a peer would otherwise keep minting stamps that sort
   * before events it has already merged, putting its next writes in the causal
   * past. Same monotonic contract as `seed`; never rewinds. Returns false,
   * leaving the clock unchanged, for a stamp more than `MAX_CLOCK_DRIFT_MS`
   * past both the wall clock and the logical time already reached.
   */
  observe(stamp: HlcStamp): boolean;
  /** The next stamp, strictly greater than every stamp handed out before it. */
  next(deviceId: string): HlcStamp;
  /** The wall part of the logical time reached so far (0 before any). */
  logicalWall(): number;
};

/**
 * The best estimate of the current time for a wall-clock reading: the reading
 * itself, unless it is more than `MAX_CLOCK_DRIFT_MS` behind logical time the
 * log has already reached — a clock reset to 1970, say. Logical time only
 * advances to stamps this device accepted as plausible, so it is a lower
 * bound on the real time; reading statistics filed under a day then land on
 * the latest day the log knows instead of in 1970.
 */
export function plausibleWallTime(reading: number, logicalWall: number): number {
  return reading < logicalWall - MAX_CLOCK_DRIFT_MS ? logicalWall : reading;
}

export function createHlcClock(now: () => number = Date.now): HlcClock {
  let wallMs = 0;
  let counter = 0;

  // Stores the highest counter already USED (here or on the stamp's device);
  // `next` is what increments past it.
  const advance = (wall: number, seenCounter: number) => {
    if (wall > wallMs) {
      wallMs = wall;
      counter = seenCounter;
    } else if (wall === wallMs) {
      counter = Math.max(counter, seenCounter);
    }
  };

  return {
    seed(seedWall, seedCounter) {
      advance(seedWall ?? 0, seedCounter ?? -1);
    },
    observe(stamp) {
      // Measured from the later of the two: a wall clock reading 1970 still
      // follows peers near the log it was seeded with.
      if (stamp.wallMs > wallMs + MAX_CLOCK_DRIFT_MS && stamp.wallMs > now() + MAX_CLOCK_DRIFT_MS) return false;
      advance(stamp.wallMs, stamp.counter);
      return true;
    },
    next(deviceId) {
      const reading = now();
      if (reading > wallMs) {
        wallMs = reading;
        counter = 0;
      } else {
        // Same millisecond, or the clock stepped backwards: keep the logical
        // time monotonic and disambiguate with the counter.
        counter += 1;
      }
      return { wallMs, counter, deviceId };
    },
    logicalWall() {
      return wallMs;
    },
  };
}
