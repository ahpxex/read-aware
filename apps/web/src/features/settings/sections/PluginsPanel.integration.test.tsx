/**
 * Settings → Plugins' installed list as the desktop app runs it: the panel,
 * the plugin host's boot enumeration and its enable/disable lifecycle, the
 * plugin store's atoms and its device-local writes, with only the native
 * plugin file manager answered (`plugins_list`, the app version) and each
 * plugin's sandbox Worker stood in for.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { wait } from "@read-aware/ui/testing";
import { getDefaultStore } from "jotai";
import { localKV } from "@/platform/local-store";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { standInPluginSandboxes, type PluginSandboxes } from "@tests/helpers/plugin-sandbox";
import type { InstalledPlugin } from "@/features/plugins";
import { PLUGIN_SCHEMA_KEY_PREFIX } from "@/features/plugins/runtime/plugin-data-snapshot";
import {
  initializePlugins,
  setPluginEnabled,
  shutdownPlugins,
  updatePluginBookAccess,
} from "@/features/plugins/runtime/plugin-host";
import { updatePluginsFromMarketplace } from "@/features/plugins/runtime/plugin-updates";
import { installedPluginsAtom, pluginsListFailureAtom } from "@/features/plugins/state/installed-plugins";
import { PluginsPanel } from "./PluginsPanel";

let app: AppDom;
let sandboxes: PluginSandboxes;
beforeEach(async () => {
  app = await installAppDom();
  sandboxes = standInPluginSandboxes();
  getDefaultStore().set(installedPluginsAtom, []);
});
afterEach(async () => {
  // The host keeps running plugins for the process, as the app does: stop them.
  await shutdownPlugins();
  sandboxes.restore();
  await app.cleanup();
  // Left failed, the next file to open Settings → Plugins would ask the shell again.
  getDefaultStore().set(pluginsListFailureAtom, null);
});

// A listing that succeeds finishes the host's one-time boot (it starts
// publishing to the shell for the rest of the process), so these tests keep
// the listing failing: what they prove is that a failure is shown and asked
// again, never remembered as an empty list.
test("installed plugins the shell could not list are an error, never the empty list's hint, and opening the page lists again", async () => {
  app.native.answer("plugin:app|version", "0.7.1");
  app.native.fail("plugins_list", "fs/no-space", "No space left on device (os error 28)");
  await initializePlugins();
  expect(app.native.callsTo("plugins_list")).toHaveLength(1);

  await app.render(<PluginsPanel />);

  // Opening the page asks again: the boot's failure is not the session's answer.
  const alert = await app.screen.findByRole("alert");
  expect(app.native.callsTo("plugins_list")).toHaveLength(2);
  expect(alert.textContent).toContain("Couldn’t list your installed plugins");
  expect(alert.textContent).toContain("The disk is full. Free up space and try again.");
  expect(alert.textContent).not.toContain("os error");
  expect(app.screen.queryByText(/No plugins installed/)).toBeNull();
  // Asking again cannot simply work until space is freed, so no retry is offered.
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a listing that may pass on its own offers a retry, which lists again", async () => {
  app.native.answer("plugin:app|version", "0.7.1");
  app.native.fail("plugins_list", "db/locked", "database is locked");
  await initializePlugins();
  await app.render(<PluginsPanel />);
  await app.screen.findByRole("alert");
  const asked = app.native.callsTo("plugins_list").length;

  app.native.fail("plugins_list", "fs/permission", "Permission denied (os error 13)");
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));

  expect((await app.screen.findByRole("alert")).textContent).toContain(
    "ReadAware doesn’t have permission to access a needed file.",
  );
  expect(app.native.callsTo("plugins_list")).toHaveLength(asked + 1);
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a boot that could not list the plugins does not spend the day's marketplace update check", async () => {
  app.native.answer("plugin:app|version", "0.7.1");
  app.native.fail("plugins_list", "fs/permission", "Permission denied (os error 13)");
  const fetched: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    fetched.push(input.toString());
    return new Response(JSON.stringify({ plugins: [] }));
  }) as typeof fetch;
  try {
    await initializePlugins();
    // As the app does ten seconds after boot.
    await updatePluginsFromMarketplace();
  } finally {
    globalThis.fetch = realFetch;
  }

  // Unknown installed plugins are not "nothing to update": the check is left
  // for a boot that lists them, rather than recorded as done for the day.
  expect(fetched).toEqual([]);
  expect(app.native.callsTo("set_kv")).toEqual([]);
});

/** Retries `assertion` while the host's pending work settles, failing with its last error. */
async function eventually(assertion: () => void): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      assertion();
      return;
    } catch (error) {
      if (attempt >= 40) throw error;
      await wait(5);
    }
  }
}

const wordCount: InstalledPlugin = {
  manifest: { id: "word-count", name: "Word Count", version: "1.0.0", schemaVersion: 1, requires: {} },
  enabled: false,
  builtin: false,
  installSource: "marketplace",
};

/**
 * Word Count installed (off unless `enabled`), its data at the schema it
 * declares, so starting it migrates nothing. The host keeps whether it is
 * enabled, its data schema and its book grant as device-local settings.
 */
async function installed(enabled = false) {
  app.native.answer("set_kv", null).answer("delete_kv", null);
  await localKV.setItemAsync(`${PLUGIN_SCHEMA_KEY_PREFIX}word-count`, "1");
  await localKV.setItemAsync("read-aware-plugins-book-access", "{}");
  getDefaultStore().set(installedPluginsAtom, [{ ...wordCount, enabled }]);
  await app.render(<PluginsPanel />);
  return app.screen.getByRole("switch", { name: "Enable Word Count" });
}

test("turning a plugin off while it is still starting leaves it off, not running", async () => {
  const toggle = await installed();
  const release = sandboxes.holdStart("word-count");

  await app.user.click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await app.user.click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  // The start the first click began finishes after the second click.
  release();

  await eventually(() => expect(sandboxes.terminated).toEqual(["word-count"]));
  expect(sandboxes.running("word-count")).toBe(false);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(JSON.parse(localKV.getItem("read-aware-plugins-enabled") ?? "{}")["word-count"]).toBe(false);
});

test("turning a plugin back on while its turning off is still pending leaves it running", async () => {
  const toggle = await installed();
  const release = sandboxes.holdStart("word-count");

  await app.user.click(toggle);
  await app.user.click(toggle);
  await app.user.click(toggle);
  release();

  await eventually(() => expect(sandboxes.running("word-count")).toBe(true));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});

test("a plugin the host cannot turn off right now stays on and says why", async () => {
  const toggle = await installed(true);
  // Running, as the app started it at boot.
  await act(async () => {
    await setPluginEnabled("word-count", true);
  });
  expect(sandboxes.running("word-count")).toBe(true);
  // Its page is saving a narrower book grant: the old sandbox is being drained.
  const draining = sandboxes.holdTerminate("word-count");
  const narrowing = updatePluginBookAccess("word-count", { mode: "book", bookId: "book-1" });

  await app.user.click(toggle);

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn’t turn off Word Count");
  // Its book access is being changed, not the plugin updated, and the toggle saves nothing.
  expect(toast.textContent).toContain(
    "Another change to this plugin is still in progress. Try again when it finishes.",
  );
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  draining();
  await narrowing;
});
