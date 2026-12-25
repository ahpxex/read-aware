/**
 * What a measured action may cost. Every figure goes into the run's report
 * (`--metrics=<file>`), so a change that stays within its limit still shows
 * against an earlier run (`--baseline=<file>`).
 *
 * The limits are about twice what a recent Mac needs: they catch work that
 * grew with the size of a book or a library, not a few milliseconds.
 */
import { type Measurement, type MemoryUse, metric } from "@ahpx/understudy";

/** Times what a limit allows on a slower machine, such as a CI runner; memory is the same on all. */
export const SLACK = Number(process.env.READAWARE_PERF_SLACK ?? 1);

export const MB = 1024 * 1024;

export interface Limits {
  /** Until the effect was on screen, in milliseconds. */
  time?: number;
  /** The longest the page stood still, in milliseconds. */
  pause: number;
  /** The share of frames that came late; for scrolling, where each shows. */
  late?: number;
}

/** Notes what an action cost, one or several times over, and checks the medians. */
export function within(name: string, measured: Measurement | Measurement[], { time, pause, late }: Limits): void {
  const runs = [measured].flat();
  if (time !== undefined) {
    const samples = runs.map((run) => run.duration);
    metric(`${name}: time`, samples, { unit: "ms", max: time * SLACK });
  }
  const pauses = runs.map((run) => run.frames.longest);
  metric(`${name}: longest pause`, pauses, { unit: "ms", max: pause * SLACK });
  if (late !== undefined) {
    const shares = runs.map(({ frames }) => frames.dropped / Math.max(1, frames.count + frames.dropped));
    metric(`${name}: late frames`, shares, { unit: "ratio", max: Math.min(1, late * SLACK), noise: 0.05 });
  }
}

/** Notes what the app holds and checks it, all of its processes together. */
export function holds(name: string, memory: MemoryUse, max: number): void {
  metric(`${name}: memory`, memory.total, { unit: "bytes", max: max * MB, noise: 60 * MB });
}
