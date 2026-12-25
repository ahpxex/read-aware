/** How long the app takes from its start until the shelf shows, and what it uses while nobody does anything. */
import { describe, test } from "bun:test";
import { expect, type LaunchedApp, metric, repeat } from "@ahpx/understudy";
import { launchReadAware, type ReadAwareLaunchOptions } from "../readaware";
import { BOOKS } from "../ui";
import { settled } from "./actions";
import { largeLibrary } from "./library";
import { holds, SLACK } from "./limits";

const LIBRARIES: { name: string; options: () => Promise<ReadAwareLaunchOptions>; start: number; memory: number }[] = [
  { name: "a small library", options: async () => ({ library: [BOOKS.berger.file] }), start: 2_000, memory: 500 },
  { name: "5,000 books", options: async () => ({ data: await largeLibrary() }), start: 2_500, memory: 700 },
];

describe("starting the app", () => {
  for (const { name, options, start, memory } of LIBRARIES) {
    test(`with ${name}`, async () => {
      const launching = await options();
      const starts = await repeat(3, async (): Promise<number> => {
        const app = await launchReadAware(launching);
        try {
          await expect(app.getByRole("button", { name: /^Info about / }).first()).toBeVisible();
          return app.startup.ready;
        } finally {
          await app.close();
        }
      });
      metric(`start with ${name}: time`, starts, { unit: "ms", max: start * SLACK, noise: 150 });

      const app: LaunchedApp = await launchReadAware(launching);
      try {
        await settled(app);
        // The clean-up a webview does once idle is over by then.
        await Bun.sleep(3_000);
        const { load } = await app.cpu(5_000);
        metric(`idle with ${name}: processor`, load, { unit: "ratio", max: 0.05 * SLACK });
        holds(`idle with ${name}`, await app.memory(), memory);
        await expect(app).toHaveLoggedNoErrors();
      } finally {
        await app.close();
      }
    });
  }
});
