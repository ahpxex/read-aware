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

test("a listing older than the installed plugin is not offered as an update", async () => {
  // The auto-updater already moved Word Count on; a mirror's cached registry still lists 1.1.0.
  getDefaultStore().set(installedPluginsAtom, [installedRow({ manifest: release("word-count", "1.2.0") })]);
  network.list([release("word-count", "1.1.0")]);
  await openMarketplace();

  await app.screen.findByText("Word Count");
  expect(app.screen.queryByRole("button", { name: "Update" })).toBeNull();
  expect(app.screen.getByText("Installed")).toBeDefined();
});
