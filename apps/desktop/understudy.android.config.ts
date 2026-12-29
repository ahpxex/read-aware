/** Understudy for ReadAware on the Android emulator: `bun run test:e2e:android`. See e2e/mobile.ts. */
import { defineConfig } from "@ahpx/understudy";
import { prepareAndroid } from "./e2e/mobile";

export default defineConfig({
  prepare: prepareAndroid,
  // One emulator: one test file at a time.
  test: { dir: "e2e/android", scenes: "../../target/e2e-scenes/android", parallel: 1 },
});
