/** Understudy for ReadAware on the iOS simulator: `bun run test:e2e:ios`. See e2e/mobile.ts. */
import { defineConfig } from "@ahpx/understudy";
import { prepareIos } from "./e2e/mobile";

export default defineConfig({
  prepare: prepareIos,
  // One simulator: one test file at a time.
  test: { dir: "e2e/ios", scenes: "../../target/e2e-scenes/ios", parallel: 1 },
});
