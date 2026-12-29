/**
 * Understudy for the performance suites in e2e/perf: heavy books, a library
 * of thousands and years of history, with a limit on what each action may
 * cost. `bun run test:e2e:perf`; see docs/development/performance.md.
 */
import { cpus, loadavg } from "node:os";
import { defineConfig } from "@ahpx/understudy";
import { SLACK } from "./e2e/perf/limits";
import base from "./understudy.config";

// Built as a release is optimised: the profile of the other suites is some
// four times slower, and hides which part of a measurement is the app's.
process.env.READAWARE_E2E_OPTIMIZED ??= "1";

export default defineConfig({
  ...base,
  prepare: async (log) => {
    const prepared = await base.prepare?.(log);
    const [load] = loadavg();
    if (load > cpus().length) {
      log(`The machine is busy (load ${load.toFixed(0)} on ${cpus().length} cores): times will be too high.`);
    }
    return prepared ?? {};
  },
  // One file at a time: two apps at work would measure each other.
  test: { dir: "e2e/perf", scenes: "../../target/e2e-scenes/perf", parallel: 1, timeout: 180_000 * SLACK },
});
