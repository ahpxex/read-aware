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
import { eventually } from "@tests/helpers/eventually";
import { standInPluginSandboxes, type PluginSandboxes } from "@tests/helpers/plugin-sandbox";
import { describeError } from "@/i18n";
import { localKV } from "@/platform/local-store";
import { installedPluginsAtom, type InstalledPlugin } from "@/features/plugins";
import { PLUGIN_SCHEMA_KEY_PREFIX } from "@/features/plugins/runtime/plugin-data-snapshot";
import { readInstalledPlugins, setPluginEnabled, shutdownPlugins } from "@/features/plugins/runtime/plugin-host";
import { PluginFacts } from "../components/PluginFacts";
import { PluginsPanel } from "./PluginsPanel";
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

async function confirmUninstall(name = "Word Count") {
  await app.user.click(app.screen.getByRole("button", { name: "Uninstall" }));
  const dialog = await app.screen.findByRole("dialog", { name: `Uninstall ${name}?` });
  const confirm = app.screen.getAllByRole("button", { name: "Uninstall" }).find((button) => dialog.contains(button));
  await app.user.click(confirm!);
}

test("uninstalling stops the plugin, removes its files and documents, and forgets its device-local state", async () => {
  await running();
  app.native.answer("plugins_uninstall", null).answer("plugin_docs_clear", null);

  await confirmUninstall();

  await app.screen.findByText("Back on Plugins");
  expect(app.native.callsTo("plugins_uninstall")).toEqual([{ id: "word-count" }]);
  expect(app.native.callsTo("plugin_docs_clear")).toEqual([{ pluginId: "word-count", everywhere: false }]);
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
  expect(toast.textContent).toContain("Couldn’t uninstall Word Count");
  expect(toast.textContent).toContain("ReadAware doesn’t have permission to access a needed file.");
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

test("an uninstall whose data the store will not clear leaves the plugin stopped, not running, and uninstalling again finishes it", async () => {
  await running();
  app.native.answer("plugins_uninstall", null).fail("plugin_docs_clear", "db/locked", "database is locked");

  await confirmUninstall();

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn’t uninstall Word Count");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  // Its files are gone: it is stopped for good and shown as such, never as on and running.
  expect(sandboxes.running("word-count")).toBe(false);
  const [plugin] = getDefaultStore().get(installedPluginsAtom);
  expect(plugin).toMatchObject({ manifest: { id: "word-count" }, enabled: false });
  expect(plugin!.error).toMatchObject({ code: "plugin/uninstall-incomplete" });
  // Its page and the Plugins list say why it is not running, and what finishes it.
  expect(describeError(plugin!.error).body).toBe(
    "This plugin’s files were removed, but its data couldn’t be cleared, so it can’t run. Uninstall it again to finish.",
  );
  // Turning it back on cannot run it; it says what finishes the job instead.
  await expect(setPluginEnabled("word-count", true)).rejects.toMatchObject({ code: "plugin/uninstall-incomplete" });
  expect(sandboxes.running("word-count")).toBe(false);

  app.native.answer("plugin_docs_clear", null);
  await eventually(() => expect(app.screen.queryByRole("dialog")).toBeNull());
  await confirmUninstall();

  await app.screen.findByText("Back on Plugins");
  expect(app.native.callsTo("plugin_docs_clear")).toEqual([
    { pluginId: "word-count", everywhere: false },
    { pluginId: "word-count", everywhere: false },
  ]);
  expect(JSON.parse(localKV.getItem(ENABLED)!)).toEqual({});
  expect(JSON.parse(localKV.getItem(PINS)!)).toEqual([]);
});

test("a plugin whose files an earlier uninstall removed but whose data it kept is still listed after a restart, and uninstalling it again clears the data", async () => {
  app.native.answer("set_kv", null).answer("delete_kv", null);
  // The app was restarted: the shell finds no files for Word Count, only its data.
  app.native.answer("plugins_list", [{ id: "word-count", filesRemoved: true }]);

  const listed = await readInstalledPlugins();

  // Listed under its id (its manifest went with its files), not running, and why.
  expect(listed).toMatchObject([
    { manifest: { id: "word-count", name: "word-count" }, enabled: false, builtin: false },
  ]);
  expect(describeError(listed[0]!.error).body).toBe(
    "This plugin’s files were removed, but its data couldn’t be cleared, so it can’t run. Uninstall it again to finish.",
  );
  getDefaultStore().set(installedPluginsAtom, listed);
  // Nothing is left to run.
  await expect(setPluginEnabled("word-count", true)).rejects.toMatchObject({ code: "plugin/uninstall-incomplete" });
  expect(sandboxes.running("word-count")).toBe(false);
  await app.render(<PluginPage />);
  app.native.answer("plugins_uninstall", null).answer("plugin_docs_clear", null);

  await confirmUninstall("word-count");

  await app.screen.findByText("Back on Plugins");
  expect(app.native.callsTo("plugin_docs_clear")).toEqual([{ pluginId: "word-count", everywhere: false }]);
  expect(getDefaultStore().get(installedPluginsAtom)).toEqual([]);
});

test("a plugin listed after a restart without its files shows no version it never declared", async () => {
  // The app was restarted: the shell finds no files for Word Count, only its data.
  app.native.answer("plugins_list", [{ id: "word-count", filesRemoved: true }]);
  const listed = await readInstalledPlugins();
  getDefaultStore().set(installedPluginsAtom, listed);

  await app.render(
    <>
      <PluginsPanel />
      <PluginFacts plugin={listed[0]!} />
    </>,
  );

  expect(app.screen.getAllByText("word-count").length).toBeGreaterThan(0);
  expect(app.screen.queryByText(/0\.0\.0/)).toBeNull();
  expect(app.screen.queryByText(/^v\d/)).toBeNull();
});

test("a plugin whose documents sync says they stay, and removes them everywhere only when the reader ticks it", async () => {
  await running();
  await act(async () => {
    getDefaultStore().set(installedPluginsAtom, [
      { ...wordCount, enabled: true, manifest: { ...wordCount.manifest, syncedCollections: ["words"] } },
    ]);
  });
  app.native.answer("plugins_uninstall", null).answer("plugin_docs_clear", null);

  await app.user.click(app.screen.getByRole("button", { name: "Uninstall" }));
  const dialog = await app.screen.findByRole("dialog", { name: "Uninstall Word Count?" });
  expect(dialog.textContent).toContain("what it saved are kept");
  const everywhere = app.screen.getByRole("checkbox", { name: "Also delete what it saved, on every device" });
  expect((everywhere as HTMLInputElement).checked).toBe(false);
  await app.user.click(everywhere);
  const confirm = app.screen.getAllByRole("button", { name: "Uninstall" }).find((button) => dialog.contains(button));
  await app.user.click(confirm!);

  await app.screen.findByText("Back on Plugins");
  expect(app.native.callsTo("plugin_docs_clear")).toEqual([{ pluginId: "word-count", everywhere: true }]);
});
