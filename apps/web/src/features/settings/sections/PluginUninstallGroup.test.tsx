/**
 * Uninstalling a plugin from its page as the desktop app runs it: the group,
 * its confirmation dialog, `usePluginUninstall`, the plugin host's uninstall
 * and its device-local bookkeeping (enabled, install source, pin, book grant),
 * with only the native plugin file manager answered (`plugins_uninstall`,
 * `plugin_docs_clear`) and the plugin's sandbox Worker stood in for.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { getDefaultStore, useAtomValue } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { standInPluginSandboxes, type PluginSandboxes } from "@tests/helpers/plugin-sandbox";
import { localKV } from "@/platform/local-store";
import { installedPluginsAtom, type InstalledPlugin } from "@/features/plugins";
import { PLUGIN_SCHEMA_KEY_PREFIX } from "@/features/plugins/runtime/plugin-data-snapshot";
import { setPluginEnabled, shutdownPlugins } from "@/features/plugins/runtime/plugin-host";
import { PluginUninstallGroup } from "./PluginUninstallGroup";

let app: AppDom;
let sandboxes: PluginSandboxes;
beforeEach(async () => {
  app = await installAppDom();
  sandboxes = standInPluginSandboxes();
  getDefaultStore().set(installedPluginsAtom, []);
});
afterEach(async () => {
  await shutdownPlugins();
  sandboxes.restore();
  await app.cleanup();
});

const ENABLED = "read-aware-plugins-enabled";
const PINS = "read-aware-plugins-pinned-settings";
const SOURCES = "read-aware-plugins-install-source";

const wordCount: InstalledPlugin = {
  manifest: { id: "word-count", name: "Word Count", version: "1.0.0", schemaVersion: 1, requires: {} },
  enabled: true,
  builtin: false,
  installSource: "marketplace",
};

/** The plugin's page, as long as the plugin is installed (Settings leaves it when it is not). */
function PluginPage() {
  const plugin = useAtomValue(installedPluginsAtom).find((entry) => entry.manifest.id === "word-count");
  return plugin ? <PluginUninstallGroup plugin={plugin} /> : <p>Back on Plugins</p>;
}

/**
 * Word Count installed, turned on, pinned to the Settings menu and running.
 * The host keeps those as device-local settings, written as they change.
 */
async function running() {
  app.native.answer("set_kv", null).answer("delete_kv", null);
  await localKV.setItemAsync(`${PLUGIN_SCHEMA_KEY_PREFIX}word-count`, "1");
  await localKV.setItemAsync("read-aware-plugins-book-access", "{}");
  await localKV.setItemAsync(ENABLED, JSON.stringify({ "word-count": true }));
  await localKV.setItemAsync(SOURCES, JSON.stringify({ "word-count": "marketplace" }));
  await localKV.setItemAsync(PINS, JSON.stringify(["word-count"]));
  getDefaultStore().set(installedPluginsAtom, [wordCount]);
  await act(async () => {
    await setPluginEnabled("word-count", true);
  });
  expect(sandboxes.running("word-count")).toBe(true);
  await app.render(<PluginPage />);
}

async function confirmUninstall() {
  await app.user.click(app.screen.getByRole("button", { name: "Uninstall" }));
  const dialog = await app.screen.findByRole("dialog", { name: "Uninstall Word Count?" });
  const confirm = app.screen.getAllByRole("button", { name: "Uninstall" }).find((button) => dialog.contains(button));
  await app.user.click(confirm!);
}

test("uninstalling stops the plugin, removes its files and documents, and forgets its device-local state", async () => {
  await running();
  app.native.answer("plugins_uninstall", null).answer("plugin_docs_clear", null);

  await confirmUninstall();

  await app.screen.findByText("Back on Plugins");
  expect(app.native.callsTo("plugins_uninstall")).toEqual([{ id: "word-count" }]);
  expect(app.native.callsTo("plugin_docs_clear")).toEqual([{ pluginId: "word-count" }]);
  expect(sandboxes.running("word-count")).toBe(false);
  expect(JSON.parse(localKV.getItem(ENABLED)!)).toEqual({});
  expect(JSON.parse(localKV.getItem(SOURCES)!)).toEqual({});
  // Installing it again starts unpinned.
  expect(JSON.parse(localKV.getItem(PINS)!)).toEqual([]);
});

test("an uninstall the disk refuses keeps the plugin installed and running, and says why", async () => {
  await running();
  app.native.fail("plugins_uninstall", "fs/permission", "Permission denied (os error 13)");

  await confirmUninstall();

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn't uninstall Word Count");
  expect(toast.textContent).toContain("ReadAware doesn't have permission to access a needed file.");
  expect(toast.textContent).not.toContain("os error");
  // Nothing was removed, so nothing changed: still listed, still on, still running.
  expect(app.screen.getAllByRole("button", { name: "Uninstall" })).not.toEqual([]);
  expect(getDefaultStore().get(installedPluginsAtom)).toMatchObject([
    { manifest: { id: "word-count" }, enabled: true },
  ]);
  expect(sandboxes.running("word-count")).toBe(true);
  expect(app.native.callsTo("plugin_docs_clear")).toEqual([]);
  expect(JSON.parse(localKV.getItem(PINS)!)).toEqual(["word-count"]);
});
