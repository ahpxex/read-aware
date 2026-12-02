import { expect, test } from "bun:test";
import type { PluginBlock, PluginContext, PluginView } from "@read-aware/plugin-types";
import { createController } from "../src/controller";
import type { ImportPort } from "../src/importer";
import { importView } from "../src/views";

function context(locale = "en", picked = true) {
  const released: string[] = [];
  const published: PluginView[] = [];
  const ctx = {
    locale,
    services: {
      resources: {
        pickDirectory: async () =>
          picked
            ? {
                cancelled: false,
                directory: { id: "dir-1", name: "Calibre Library", expiresAt: Date.now() + 3600_000 },
              }
            : { cancelled: true, directory: null },
        releaseDirectory: async (id: string) => {
          released.push(id);
        },
      },
      ui: {
        publishView: async (_channel: unknown, update: { view: PluginView }) => {
          published.push(update.view);
          return { status: "applied" };
        },
      },
    },
  } as unknown as PluginContext;
  return { ctx, released, published };
}

/** A port whose library folder has no metadata.db. */
const notALibrary = {
  listDirectory: async () => ({ entries: [], nextCursor: null, omittedCount: 0 }),
  listFormats: async () => [],
} as unknown as ImportPort;

const texts = (view: PluginView) => JSON.stringify((view as { blocks: PluginBlock[] }).blocks);

test("the page explains the import, then follows a run it did not start to its end", async () => {
  const { ctx, released, published } = context();
  const controller = createController(ctx, () => notALibrary);
  const view = importView(ctx, controller);
  expect(texts(view)).toContain("metadata.db");
  const subscription = await view.live!.subscribe({ id: "c1" });
  expect(await controller.start()).toEqual({ cancelled: false });
  // The run ends on its own; the page shows the localized reason, never the raw code.
  await new Promise((resolve) => setTimeout(resolve, 10));
  const last = published[published.length - 1]!;
  expect(texts(last)).toContain("isn't a Calibre library");
  expect(texts(last)).not.toContain("calibre/not-a-library");
  expect(released).toEqual(["dir-1"]);
  expect(controller.running()).toBe(false);
  subscription.dispose();
});

test("cancelling the folder picker starts nothing", async () => {
  const { ctx, released } = context("en", false);
  const controller = createController(ctx, () => notALibrary);
  expect(await controller.start()).toEqual({ cancelled: true });
  expect(controller.state()).toBeNull();
  expect(released).toEqual([]);
});

test("Chinese locales without a script tag read the matching script", () => {
  for (const [locale, expected] of [
    ["zh-Hans", "从 Calibre 导入"],
    ["zh-CN", "从 Calibre 导入"],
    ["zh", "从 Calibre 导入"],
    ["zh-TW", "從 Calibre 匯入"],
    ["fr-CA", "Importer depuis Calibre"],
  ]) {
    const { ctx } = context(locale);
    expect(
      importView(
        ctx,
        createController(ctx, () => notALibrary),
      ).title,
    ).toBe(expected);
  }
});
