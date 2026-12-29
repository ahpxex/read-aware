/**
 * Understudy for ReadAware across devices: the desktop app, the iOS simulator
 * and the Android emulator on one sync account, `bun run test:e2e:devices`.
 * See e2e/devices.
 */
import { defineConfig, type Prepared } from "@ahpx/understudy";
import { prepareAndroid, prepareIos } from "./e2e/mobile";
import { prepare as prepareDesktop } from "./e2e/readaware";

export default defineConfig({
  // One after another: both phone builds write the same frontend bundle,
  // and each embeds its own copy before the next one starts.
  prepare: async (log) => {
    const prepared: Prepared[] = [];
    try {
      prepared.push(await prepareDesktop(log));
      prepared.push(await prepareIos(log));
      prepared.push(await prepareAndroid(log));
    } catch (error) {
      for (const done of prepared.reverse()) await done.stop?.();
      throw error;
    }
    return {
      stop: async () => {
        for (const done of prepared.reverse()) await done.stop?.();
      },
    };
  },
  // One simulator, one emulator and one relay port: one test file at a time.
  test: { dir: "e2e/devices", scenes: "../../target/e2e-scenes/devices", parallel: 1 },
});
