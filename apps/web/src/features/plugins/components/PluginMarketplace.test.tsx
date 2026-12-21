/**
 * The plugin marketplace as the desktop app runs it: the listing, the
 * registry load and install hooks, the install consent dialog, the plugin
 * host's staged install and its device-local writes, and the plugin store.
 * Three things stand in: the marketplace's network (`fetch`, the seam its own
 * tests use), the native plugin file manager (staging, committing and the
 * update journal, answered as fixtures) and each plugin's sandbox Worker
 * (`tests/helpers/plugin-sandbox.ts`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { localKV } from "@/platform/local-store";
import { standInPluginSandboxes, type PluginSandboxes } from "@tests/helpers/plugin-sandbox";
import type { InstalledPlugin, PluginManifest } from "../lib/plugin-types";
import { shutdownPlugins } from "../runtime/plugin-host";
import { installedPluginsAtom, pluginInstallConsentAtom } from "../state/plugin-store";
import { PluginInstallConsentDialog } from "./PluginInstallConsentDialog";
import { PluginMarketplace } from "./PluginMarketplace";

let app: AppDom;
let sandboxes: PluginSandboxes;
let network: Marketplace;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  app = await installAppDom();
  sandboxes = standInPluginSandboxes();
  network = marketplace();
  // The mirror that answered is remembered as a device-local setting.
  app.native.answer("set_kv", null);
  const store = getDefaultStore();
  store.set(installedPluginsAtom, []);
  store.set(pluginInstallConsentAtom, null);
});
afterEach(async () => {
  await shutdownPlugins();
  sandboxes.restore();
  globalThis.fetch = realFetch;
  await app.cleanup();
});

/** A release as the registry lists it and as its folder's manifest declares it. */
function release(id: string, version: string, extra: Partial<PluginManifest> = {}): PluginManifest {
  return { id, name: id === "word-count" ? "Word Count" : id, version, schemaVersion: 1, requires: {}, ...extra };
}

type Marketplace = {
  /** The registry's entries from now on; a function answers each fetch (a promise holds it). */
  list(entries: PluginManifest[] | (() => Promise<PluginManifest[]>)): void;
  /** Publishes a release's folder (its manifest and main.js). */
  publish(manifest: PluginManifest): void;
  /** Every path fetched, in order, without the mirror. */
  readonly fetched: string[];
  /** The registry fails from now on, as an unreachable mirror does. */
  fail(): void;
};

/** The marketplace repo behind both mirrors. */
function marketplace(): Marketplace {
  let registry: PluginManifest[] | (() => Promise<PluginManifest[]>) = [];
  let down = false;
  const folders = new Map<string, PluginManifest>();
  const fetched: string[] = [];
  globalThis.fetch = (async (input: string | URL) => {
    const path = input.toString().replace(/^https:\/\/[^/]+\/[^/]+\/[^/@]+(?:@main|\/main)\//, "");
    fetched.push(path);
    if (down) throw new TypeError("Failed to fetch");
    if (path === "registry.json") {
      const entries = typeof registry === "function" ? await registry() : registry;
      return new Response(JSON.stringify({ plugins: entries }));
    }
    const [, id, file] = /^plugins\/([^/]+)\/(.+)$/.exec(path) ?? [];
    const folder = id ? folders.get(id) : undefined;
    if (folder && file === "manifest.json") return new Response(JSON.stringify(folder));
    if (folder && file === "main.js") return new Response("export default { activate() {} };");
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
  return {
    list(entries) {
      registry = entries;
    },
    publish(manifest) {
      folders.set(manifest.id, manifest);
    },
    fetched,
    fail() {
      down = true;
    },
  };
}

/**
 * The native plugin file manager, answered as fixtures: a staged candidate
 * echoes the manifest it was given, a commit installs it, and the update
 * journal records each step. Device-local settings (enabled, install source,
 * book grant, data schema) are written as the host changes them.
 */
function pluginFiles() {
  const staged = new Map<string, string>();
  app.native
    .answer("plugins_stage_files", ({ id, files }: { id: string; files: Array<{ path: string; content: string }> }) => {
      const manifest = files.find((file) => file.path === "manifest.json")!.content;
      const token = `candidate-${id}-${staged.size}`;
      staged.set(token, manifest);
      return { id, token, manifest };
    })
    .answer("plugin_data_snapshot", ({ pluginId }: { pluginId: string }) => ({
      pluginId,
      kv: {},
      documents: [],
      schema: null,
    }))
    .answer("plugins_update_begin", (args: { pluginId: string; updateId: string; candidateToken: string | null }) => ({
      ...args,
      hadPrevious: false,
      baseline: { pluginId: args.pluginId, kv: {}, documents: [], schema: null },
      phase: "prepared",
      accepted: null,
    }))
    .answer("plugins_commit_candidate", ({ token }: { token: string }) => ({
      id: JSON.parse(staged.get(token)!).id,
      manifest: staged.get(token)!,
    }))
    .answer("plugins_update_accept", (args: { updateId: string }) => ({
      updateId: args.updateId,
      phase: "accepted",
      accepted: { kv: {}, documents: [], schema: null },
    }))
    .answer("plugins_update_finish", null)
    .answer("plugins_discard_candidate", null);
}

async function openMarketplace() {
  await app.render(
    <>
      <PluginMarketplace />
      <PluginInstallConsentDialog />
    </>,
  );
}

function installedRow(plugin: Partial<InstalledPlugin> & { manifest: PluginManifest }): InstalledPlugin {
  return { enabled: true, builtin: false, installSource: "marketplace", ...plugin };
}

test("a registry that cannot be reached is an error with a retry, never the empty marketplace", async () => {
  network.fail();
  await openMarketplace();

  expect(await app.screen.findByText("Could not load the marketplace.")).toBeDefined();
  expect(app.screen.queryByText("No plugins published yet.")).toBeNull();

  network = marketplace();
  network.list([release("word-count", "1.0.0")]);
  await app.user.click(app.screen.getByRole("button", { name: "Retry" }));
  expect(await app.screen.findByText("Word Count")).toBeDefined();
});

test("a listing older than the installed plugin is not offered as an update", async () => {
  // The auto-updater already moved Word Count on; a mirror's cached registry still lists 1.1.0.
  getDefaultStore().set(installedPluginsAtom, [installedRow({ manifest: release("word-count", "1.2.0") })]);
  network.list([release("word-count", "1.1.0")]);
  await openMarketplace();

  await app.screen.findByText("Word Count");
  expect(app.screen.queryByRole("button", { name: "Update" })).toBeNull();
  expect(app.screen.getByText("Installed")).toBeDefined();
});

test("cancelling consent installs nothing: no file is staged and nothing starts", async () => {
  pluginFiles();
  network.list([release("word-count", "1.0.0")]);
  network.publish(release("word-count", "1.0.0", { permissions: ["library:read"] }));
  await openMarketplace();

  await app.user.click(await app.screen.findByRole("button", { name: "Install" }));
  const consent = await app.screen.findByRole("dialog", { name: "Install Word Count?" });
  expect(consent.textContent).toContain("Read library");
  await app.user.click(app.screen.getByRole("button", { name: "Cancel" }));

  expect(app.native.callsTo("plugins_stage_files")).toEqual([]);
  expect(sandboxes.starts).toEqual([]);
  expect(getDefaultStore().get(installedPluginsAtom)).toEqual([]);
  expect(app.screen.getByRole("button", { name: "Install" }).hasAttribute("disabled")).toBe(false);
});

test("an install the disk refuses says why in the app's words and lists nothing as installed", async () => {
  pluginFiles();
  app.native.fail("plugins_stage_files", "fs/no-space", "No space left on device (os error 28)");
  network.list([release("word-count", "1.0.0")]);
  network.publish(release("word-count", "1.0.0"));
  await openMarketplace();

  await app.user.click(await app.screen.findByRole("button", { name: "Install" }));
  await app.screen.findByRole("dialog", { name: "Install Word Count?" });
  // The page behind the dialog is hidden from the accessibility tree: this is the dialog's Install.
  await app.user.click(app.screen.getByRole("button", { name: "Install" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("The disk is full. Free up space and try again.");
  expect(toast.textContent).not.toContain("os error");
  expect(getDefaultStore().get(installedPluginsAtom)).toEqual([]);
  expect(sandboxes.starts).toEqual([]);
  expect(app.screen.getByRole("button", { name: "Install" }).hasAttribute("disabled")).toBe(false);
});

test("installing from the marketplace stages the listed release, starts it under the consented grant and says so", async () => {
  pluginFiles();
  network.list([release("word-count", "1.0.0")]);
  network.publish(release("word-count", "1.0.0", { permissions: ["library:read"] }));
  await openMarketplace();

  await app.user.click(await app.screen.findByRole("button", { name: "Install" }));
  await app.screen.findByRole("dialog", { name: "Install Word Count?" });
  await app.user.click(app.screen.getByRole("button", { name: "Install" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Word Count installed and enabled");
  expect(
    app.native
      .callsTo("plugins_stage_files")
      .map(({ files }) => (files as Array<{ path: string }>).map((file) => file.path)),
  ).toEqual([["manifest.json", "main.js"]]);
  expect(sandboxes.starts.map(({ id, version, bookAccess }) => [id, version, bookAccess])).toEqual([
    ["word-count", "1.0.0", { mode: "all" }],
  ]);
  expect(sandboxes.running("word-count")).toBe(true);
  expect(getDefaultStore().get(installedPluginsAtom)).toMatchObject([
    { manifest: { id: "word-count", version: "1.0.0" }, enabled: true, installSource: "marketplace" },
  ]);
  expect(await app.screen.findByText("Installed")).toBeDefined();
});

test("a double click on Install asks for consent once and fetches the release once", async () => {
  pluginFiles();
  network.list([release("word-count", "1.0.0")]);
  network.publish(release("word-count", "1.0.0"));
  await openMarketplace();

  await app.user.dblClick(await app.screen.findByRole("button", { name: "Install" }));
  await app.screen.findByRole("dialog", { name: "Install Word Count?" });

  expect(network.fetched.filter((path) => path === "plugins/word-count/manifest.json")).toHaveLength(1);
  await app.user.click(app.screen.getByRole("button", { name: "Cancel" }));
  expect(app.screen.queryByRole("status")).toBeNull();
});

test("updating a plugin the reader turned off replaces its files without starting it", async () => {
  pluginFiles();
  await localKV.setItemAsync("read-aware-plugins-enabled", JSON.stringify({ "word-count": false }));
  getDefaultStore().set(installedPluginsAtom, [
    installedRow({ manifest: release("word-count", "1.0.0"), enabled: false, bookAccess: { mode: "all" } }),
  ]);
  network.list([release("word-count", "1.1.0")]);
  network.publish(release("word-count", "1.1.0", { permissions: ["library:read"] }));
  await openMarketplace();

  await app.user.click(await app.screen.findByRole("button", { name: "Update" }));
  await app.screen.findByRole("dialog", { name: "Install Word Count?" });
  await app.user.click(app.screen.getByRole("button", { name: "Install" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Word Count updated to v1.1.0");
  expect(toast.textContent).not.toContain("enabled");
  expect(getDefaultStore().get(installedPluginsAtom)).toMatchObject([
    { manifest: { id: "word-count", version: "1.1.0" }, enabled: false, bookAccess: { mode: "all" } },
  ]);
  expect(sandboxes.starts).toEqual([]);
  expect(JSON.parse(localKV.getItem("read-aware-plugins-enabled") ?? "{}")).toEqual({ "word-count": false });
});
