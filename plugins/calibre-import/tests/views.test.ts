import { expect, test } from "bun:test";
import type { PluginBlock, PluginContext, PluginView } from "@read-aware/plugin-types";
import { createController } from "../src/controller";
import type { ImportPort } from "../src/importer";
import { importView } from "../src/views";
import { createLiveView } from "../../../apps/web/src/features/plugins/runtime/plugin-live-view";

type DirectoryAccess = "desktop" | "phone" | "failing";

function context(locale = "en", picked = true, access: DirectoryAccess = "desktop") {
  const released: string[] = [];
  let picks = 0;
  const published: PluginView[] = [];
  const ctx = {
    locale,
    services: {
      resources: {
        pickDirectory: async () =>
          ++picks && picked
            ? {
                cancelled: false,
                directory: { id: "dir-1", name: "Calibre Library", expiresAt: Date.now() + 3600_000 },
              }
            : { cancelled: true, directory: null },
        releaseDirectory: async (id: string) => {
          released.push(id);
        },
      },
      session: {
        operationAvailability: async (query: { operation: string }) => {
          if (access === "failing") throw new Error("host unavailable");
          const phone = access === "phone";
          return {
            operation: query.operation,
            state: phone ? "unavailable" : "available",
            conditions: [
              phone
                ? {
                    kind: "provider",
                    state: "unavailable",
                    reason: "resource-desktop-required",
                    errorCode: "platform/desktop-only",
                  }
                : { kind: "provider", state: "satisfied", reason: "resource-directory-picker" },
            ],
            remoteChecked: false,
          };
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
  ctx.services.ui.liveView = createLiveView(() => ctx.services.ui.publishView);
  return { ctx, released, published, picks: () => picks };
}

/** A port whose library folder has no metadata.db. */
const notALibrary = {
  openDirectoryFile: async (_id: string, path: string) => {
    throw Object.assign(new Error(path), { code: "fs/not-found" });
  },
  listFormats: async () => [],
} as unknown as ImportPort;

const texts = (view: PluginView) => JSON.stringify((view as { blocks: PluginBlock[] }).blocks);

test("the page explains the import, then follows a run it did not start to its end", async () => {
  const { ctx, released, published } = context();
  const controller = createController(ctx, () => notALibrary);
  const view = await importView(ctx, controller);
  expect(texts(view)).toContain("metadata.db");
  expect(texts(view)).not.toContain("desktop app");
  const subscription = await view.live!.subscribe({ id: "c1" });
  expect(await controller.start()).toEqual({ cancelled: false });
  // The run ends on its own; the page shows the localized reason, never the raw code.
  await new Promise((resolve) => setTimeout(resolve, 10));
  const last = published[published.length - 1]!;
  expect(texts(last)).toContain("isn’t a Calibre library");
  expect(texts(last)).not.toContain("calibre/not-a-library");
  expect(released).toEqual(["dir-1"]);
  expect(controller.running()).toBe(false);
  subscription.dispose();
});

test("on the settings page the import is a named group, in a dialog it is not", async () => {
  const { ctx } = context("zh-Hans");
  const controller = createController(ctx, () => notALibrary);
  const page = (await importView(ctx, controller, "page")) as { blocks: PluginBlock[] };
  expect(page.blocks).toMatchObject([{ kind: "section", title: "导入" }]);
  const dialog = (await importView(ctx, controller)) as { blocks: PluginBlock[] };
  expect(dialog.blocks.map(({ kind }) => kind)).not.toContain("section");
});

test("cancelling the folder picker starts nothing", async () => {
  const { ctx, released } = context("en", false);
  const controller = createController(ctx, () => notALibrary);
  expect(await controller.start()).toEqual({ cancelled: true });
  expect(controller.state()).toBeNull();
  expect(released).toEqual([]);
});

const chooseAction = (view: PluginView) =>
  (view as { blocks: PluginBlock[] }).blocks.flatMap((block) => (block.kind === "actions" ? block.actions : []))[0]!;

test("on a phone the page says the import needs the desktop app and the button is inert", async () => {
  const { ctx, picks } = context("zh-Hans", true, "phone");
  const view = await importView(
    ctx,
    createController(ctx, () => notALibrary),
  );
  expect(texts(view)).toContain("ReadAware 桌面版");
  expect(chooseAction(view)).toMatchObject({ id: "choose", disabled: true });
  expect(picks()).toBe(0);
});

test("an unanswered availability check still offers the folder picker", async () => {
  const { ctx } = context("en", true, "failing");
  const view = await importView(
    ctx,
    createController(ctx, () => notALibrary),
  );
  expect(chooseAction(view).disabled).toBeUndefined();
  expect(texts(view)).not.toContain("desktop app");
});

test("the view leaves its heading to the host, which already names the plugin", async () => {
  const { ctx } = context("en");
  const view = await importView(
    ctx,
    createController(ctx, () => notALibrary),
  );
  expect(view.title).toBeUndefined();
});

test("Chinese locales without a script tag read the matching script", async () => {
  for (const [locale, expected] of [
    ["zh-Hans", "选择 Calibre 书库…"],
    ["zh-CN", "选择 Calibre 书库…"],
    ["zh", "选择 Calibre 书库…"],
    ["zh-TW", "選擇 Calibre 書庫…"],
    ["fr-CA", "Choisir la bibliothèque Calibre…"],
  ]) {
    const { ctx } = context(locale);
    const view = await importView(
      ctx,
      createController(ctx, () => notALibrary),
    );
    expect(chooseAction(view).label).toBe(expected);
  }
});
