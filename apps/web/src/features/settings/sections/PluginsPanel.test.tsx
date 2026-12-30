import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createStore, getDefaultStore, Provider } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import * as dialog from "@/platform/native-dialog";
import * as environment from "@/platform/environment";
import { requestedMarketplacePluginAtom } from "@/features/plugins";
import { PluginsPanel } from "./PluginsPanel";

let app: AppDom;
const restore: (() => void)[] = [];

beforeEach(async () => {
  app = await installAppDom();
});

afterEach(async () => {
  while (restore.length > 0) restore.pop()?.();
  await app.cleanup();
});

function track<T extends { mockRestore(): void }>(spy: T): T {
  restore.push(() => spy.mockRestore());
  return spy;
}

async function renderPanel(shell: { mobile: boolean }) {
  track(spyOn(environment, "isMobileOS").mockReturnValue(shell.mobile));
  await app.render(
    <Provider store={createStore()}>
      <PluginsPanel />
    </Provider>,
  );
}

/**
 * A phone's system picker cannot hand the native side a readable folder, and
 * the zip it hands over is a `content://` URI, not a path. Mobile therefore
 * offers the zip install alone, and stages exactly what the picker returned
 * (the shell resolves the URI like a picked book).
 */
test("on a phone, Install opens the zip picker only and stages the picked content URI", async () => {
  const pick = "content://com.android.providers.downloads.documents/document/31";
  const openSpy = track(spyOn(dialog, "open").mockResolvedValue(pick));
  // Staging refuses the archive, which ends the flow there.
  app.native.fail("plugins_stage_zip", "plugin/invalid-package", "stop after staging");
  await renderPanel({ mobile: true });

  expect(app.screen.queryByText("From folder…")).toBeNull();
  const install = app.screen.getByRole("button", { name: "Install plugin…" });
  expect((install as HTMLButtonElement).disabled).toBe(false);

  await app.user.click(install);

  expect(openSpy).toHaveBeenCalledTimes(1);
  expect(openSpy).toHaveBeenCalledWith({ multiple: false, filters: [{ name: "Plugin archive", extensions: ["zip"] }] });
  expect(openSpy).not.toHaveBeenCalledWith(expect.objectContaining({ directory: true }));
  expect(app.native.callsTo("plugins_stage_zip")).toEqual([{ zipPath: pick }]);
});

test("on the desktop, Install offers both the zip and the folder install", async () => {
  track(spyOn(dialog, "open").mockResolvedValue(null));
  await renderPanel({ mobile: false });

  expect(app.screen.queryByRole("button", { name: "Install plugin…" })).toBeNull();
  await app.user.click(app.screen.getByRole("button", { name: /^Install plugin/ }));
  expect(await app.screen.findByText("From zip…")).toBeDefined();
  expect(app.screen.getByText("From folder…")).toBeDefined();
});

test("a link to one marketplace plugin shows it alone, until the reader searches for something else", async () => {
  const realFetch = globalThis.fetch;
  restore.push(() => {
    globalThis.fetch = realFetch;
  });
  const listed = (id: string, name: string) => ({ id, name, version: "1.0.0", schemaVersion: 1, requires: {} });
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ plugins: [listed("word-count", "Word Count"), listed("rss-reader", "RSS Reader")] }),
    )) as unknown as typeof fetch;
  // The mirror that answered is remembered as a device-local setting.
  app.native.answer("set_kv", null);
  track(spyOn(environment, "isMobileOS").mockReturnValue(false));
  // The marketplace's listing is kept in the app's own store.
  const store = getDefaultStore();
  store.set(requestedMarketplacePluginAtom, "word-count");
  restore.push(() => store.set(requestedMarketplacePluginAtom, null));
  await app.render(<PluginsPanel />);

  expect(await app.screen.findByText("Word Count")).toBeDefined();
  expect(app.screen.queryByText("RSS Reader")).toBeNull();
  // The one search field of both lists says what the link looked for.
  const search = app.screen.getByRole("searchbox") as HTMLInputElement;
  expect(search.value).toBe("word-count");

  await app.user.clear(search);
  expect(await app.screen.findByText("RSS Reader")).toBeDefined();
  await app.user.type(search, "rss");
  expect(app.screen.queryByText("Word Count")).toBeNull();
});
