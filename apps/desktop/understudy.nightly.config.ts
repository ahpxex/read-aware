/**
 * Understudy for the desktop suites that run nightly rather than on every
 * pull request: the heavy multi-device sync scenarios in e2e/nightly (crashes
 * in every phase, concurrent edits and merges, backlogs, large books, a soak
 * over a faulty network). `bun run test:e2e:nightly`; see
 * docs/development/e2e-testing.md.
 */
import { defineConfig } from "@ahpx/understudy";
import base from "./understudy.config";

export default defineConfig({
  ...base,
  // Each file starts its own relay and three apps: two files at a time on a
  // laptop, one on CI (--parallel=1) like the per-PR suites.
  test: { dir: "e2e/nightly", scenes: "../../target/e2e-scenes/nightly", parallel: 2, timeout: 300_000 },
});
