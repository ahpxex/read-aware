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
import { act } from "react";
import { AppError, ERR_PLUGIN_UPDATE_REQUIRED, ERR_PLUGIN_WITHDRAWN } from "@read-aware/core";
import { getDefaultStore, useAtomValue } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { localKV } from "@/platform/local-store";
import { standInPluginSandboxes, type PluginSandboxes } from "@tests/helpers/plugin-sandbox";
import type { InstalledPlugin, PluginManifest } from "../lib/plugin-types";
import { installPluginFiles, setPluginEnabled, shutdownPlugins } from "../runtime/plugin-host";
import type { PluginUpdateJournal } from "../runtime/plugin-update-journal";
import { requestedMarketplacePluginAtom } from "../lib/marketplace-link";
import { applyWithdrawnPlugins } from "../runtime/plugin-withdrawals";
import { installedPluginsAtom } from "../state/installed-plugins";
import { pluginInstallConsentAtom } from "../state/install-consent";
import { useOutdatedPluginUpdates } from "../hooks/useOutdatedPluginUpdates";
import { PluginActivationError } from "./PluginActivationError";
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
  app.native.answer("set_kv", null).answer("delete_kv", null);
  await localKV.removeItemAsync("read-aware-plugins-withdrawn");
  const store = getDefaultStore();
  store.set(installedPluginsAtom, []);
  store.set(pluginInstallConsentAtom, null);
  store.set(requestedMarketplacePluginAtom, null);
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
  /** The registry's withdrawn list from now on. */
  withdraw(plugins: Array<{ id: string; through?: string }>): void;
  /** Publishes a release's folder (its manifest and main.js). */
  publish(manifest: PluginManifest): void;
  /** Every path fetched, in order, without the mirror. */
  readonly fetched: string[];
  /** The registry fails from now on, as an unreachable mirror does. */
  fail(): void;
  /** The registry answers with a page that is no listing from now on, as a broken publish does. */
  corrupt(): void;
  /** The next fetch of `path` waits, as a slow download does, until the returned function is called. */
  hold(path: string): () => void;
};

/** The marketplace repo behind both mirrors. */
function marketplace(): Marketplace {
  let registry: PluginManifest[] | (() => Promise<PluginManifest[]>) = [];
  let withdrawn: { revision: number; plugins: Array<{ id: string; through?: string }> } | undefined;
  let down = false;
  let corrupt = false;
  const folders = new Map<string, PluginManifest>();
  const fetched: string[] = [];
  const held = new Map<string, Promise<void>>();
  globalThis.fetch = (async (input: string | URL) => {
    const path = input.toString().replace(/^https:\/\/[^/]+\/[^/]+\/[^/@]+(?:@main|\/main)\//, "");
    fetched.push(path);
    const hold = held.get(path);
    if (hold) {
      held.delete(path);
      await hold;
    }
    if (down) throw new TypeError("Failed to fetch");
    if (path === "registry.json") {
      if (corrupt) return new Response("<html>Not a listing</html>");
      const entries = typeof registry === "function" ? await registry() : registry;
      return new Response(JSON.stringify({ plugins: entries, withdrawn }));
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
    withdraw(plugins) {
      withdrawn = { revision: (withdrawn?.revision ?? 0) + 1, plugins };
    },
    publish(manifest) {
      folders.set(manifest.id, manifest);
    },
    fetched,
    fail() {
      down = true;
    },
    corrupt() {
      corrupt = true;
    },
    hold(path) {
      let release!: () => void;
      held.set(path, new Promise<void>((resolve) => (release = resolve)));
      return release;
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
  const journals = new Map<string, PluginUpdateJournal>();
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
    .answer("plugins_update_begin", (args: { pluginId: string; updateId: string; candidateToken: string | null }) => {
      const journal: PluginUpdateJournal = {
        ...args,
        hadPrevious: false,
        baseline: { pluginId: args.pluginId, kv: {}, documents: [], schema: null },
        phase: "prepared",
        accepted: null,
      };
      journals.set(args.updateId, journal);
      return journal;
    })
    .answer("plugins_commit_candidate", ({ token }: { token: string }) => ({
      id: JSON.parse(staged.get(token)!).id,
      manifest: staged.get(token)!,
      builtin: false,
    }))
    // The native side answers with the whole journal, now accepted with the
    // plugin's data as the host expected it.
    .answer(
      "plugins_update_accept",
      (args: { updateId: string; expectedKv: Record<string, string>; expectedSchema?: string | null }) => {
        const journal = journals.get(args.updateId)!;
        return {
          ...journal,
          phase: "accepted",
          accepted: {
            pluginId: journal.pluginId,
            kv: args.expectedKv,
            documents: [],
            schema: args.expectedSchema ?? null,
          },
        };
      },
    )
    .answer("plugins_update_finish", null)
    .answer("plugins_discard_candidate", null);
}

async function openMarketplace() {
  await app.render(
    <>
      <PluginMarketplace query="" />
      <PluginInstallConsentDialog />
    </>,
  );
}

/** Approves the install consent dialog for Word Count as it opened. */
/** Approves the consent dialog: an install's, or with `"Update"` an update's, which says so. */
async function approveConsent(action: "Install" | "Update" = "Install") {
  const dialog = await app.screen.findByRole("dialog", { name: `${action} Word Count?` });
  const confirm = app.screen.getAllByRole("button", { name: action }).find((button) => dialog.contains(button));
  await app.user.click(confirm!);
}

function installedRow(plugin: Partial<InstalledPlugin> & { manifest: PluginManifest }): InstalledPlugin {
  return { enabled: true, builtin: false, installSource: "marketplace", ...plugin };
}

test("a registry that cannot be reached is an error with a retry, never the empty marketplace", async () => {
  network.fail();
  await openMarketplace();

  expect(
    await app.screen.findByText("Couldn’t reach the plugin marketplace. Check your connection and try again."),
  ).toBeDefined();
  expect(app.screen.queryByText("No plugins published yet.")).toBeNull();

  network = marketplace();
  network.list([release("word-count", "1.0.0")]);
  await app.user.click(app.screen.getByRole("button", { name: "Retry" }));
  expect(await app.screen.findByText("Word Count")).toBeDefined();
});

test("a registry the app cannot read is an error without a retry, which would fetch the same listing", async () => {
  network.corrupt();
  await openMarketplace();

  expect(
    await app.screen.findByText(
      "The plugin marketplace needs a newer version of ReadAware. Update ReadAware, then try again.",
    ),
  ).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(app.screen.queryByText("No plugins published yet.")).toBeNull();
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
  await approveConsent();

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
  await approveConsent();

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Word Count installed and enabled");
  expect(
    app.native
      .callsTo("plugins_stage_files")
      .map((args) => (args as { files: Array<{ path: string }> }).files.map((file) => file.path)),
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
  // The consent is for an update, from the installed version to the release.
  const consent = await app.screen.findByRole("dialog", { name: "Update Word Count?" });
  expect(consent.textContent).toContain("v1.0.0 → v1.1.0");
  await approveConsent("Update");

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Word Count updated to v1.1.0");
  expect(toast.textContent).not.toContain("enabled");
  expect(getDefaultStore().get(installedPluginsAtom)).toMatchObject([
    { manifest: { id: "word-count", version: "1.1.0" }, enabled: false, bookAccess: { mode: "all" } },
  ]);
  expect(sandboxes.starts).toEqual([]);
  expect(JSON.parse(localKV.getItem("read-aware-plugins-enabled") ?? "{}")).toEqual({ "word-count": false });
});

/** The update offer on an outdated plugin's page, as Settings shows it. */
function OutdatedPluginPage() {
  const plugin = useAtomValue(installedPluginsAtom).find((entry) => entry.manifest.id === "word-count")!;
  const offer = useOutdatedPluginUpdates([plugin], []);
  return plugin.error ? (
    <PluginActivationError error={plugin.error} update={offer(plugin)} onCheckAppUpdate={() => {}} />
  ) : null;
}

test("an update started on the plugin's page shows in the marketplace too, and the host refuses a second one", async () => {
  pluginFiles();
  getDefaultStore().set(installedPluginsAtom, [
    installedRow({
      manifest: release("word-count", "1.0.0"),
      enabled: false,
      bookAccess: { mode: "all" },
      error: new AppError(ERR_PLUGIN_UPDATE_REQUIRED, "targets older host contracts"),
    }),
  ]);
  app.native.answer("set_kv_batch", null);
  network.list([release("word-count", "1.1.0")]);
  network.publish(release("word-count", "1.1.0"));
  const download = network.hold("plugins/word-count/main.js");
  await app.render(
    <>
      <OutdatedPluginPage />
      <PluginMarketplace query="" />
      <PluginInstallConsentDialog />
    </>,
  );

  await app.user.click(await app.screen.findByRole("button", { name: "Update to v1.1.0" }));
  await approveConsent("Update");
  await eventually(() => expect(network.fetched).toContain("plugins/word-count/main.js"));

  // The marketplace knows the plugin is being installed: it offers no second update.
  const marketplaceUpdate = await app.screen.findByRole("button", { name: "Installing…" });
  expect(marketplaceUpdate.hasAttribute("disabled")).toBe(true);
  // Nor does the host take one, whoever asks.
  await expect(installPluginFiles("word-count", [])).rejects.toMatchObject({ code: "plugin/install-busy" });

  download();
  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Word Count updated to v1.1.0");
  expect(app.native.callsTo("plugins_stage_files")).toHaveLength(1);
});

test("a running plugin the marketplace withdrew stops, cannot be turned on, and runs again once it is cleared", async () => {
  pluginFiles();
  network.list([release("word-count", "1.0.0")]);
  network.publish(release("word-count", "1.0.0"));
  await openMarketplace();
  await app.user.click(await app.screen.findByRole("button", { name: "Install" }));
  await approveConsent();
  await eventually(() => expect(sandboxes.running("word-count")).toBe(true));

  await act(() => applyWithdrawnPlugins({ revision: 1, plugins: [{ id: "word-count" }] }));
  const installed = () => getDefaultStore().get(installedPluginsAtom)[0]!;
  expect(sandboxes.running("word-count")).toBe(false);
  // The reader's own choice stays: it is on, and says why it does not run.
  expect(installed()).toMatchObject({ enabled: true, error: { code: ERR_PLUGIN_WITHDRAWN } });
  await act(() => setPluginEnabled("word-count", false));
  await act(() => setPluginEnabled("word-count", true));
  expect(sandboxes.running("word-count")).toBe(false);

  await act(() => applyWithdrawnPlugins({ revision: 2, plugins: [] }));
  expect(sandboxes.running("word-count")).toBe(true);
  expect(installed().error).toBeUndefined();
});

test("a withdrawn plugin is not listed, and a link to it says it may have been withdrawn", async () => {
  network.list([release("word-count", "1.0.0"), release("rss-reader", "1.0.0")]);
  network.withdraw([{ id: "word-count" }]);
  getDefaultStore().set(requestedMarketplacePluginAtom, "word-count");
  await openMarketplace();

  expect(
    await app.screen.findByText("This plugin isn’t in the marketplace. It may have been withdrawn."),
  ).toBeDefined();
  // Searching on the page leaves the link behind.
  await act(async () => getDefaultStore().set(requestedMarketplacePluginAtom, null));
  expect(await app.screen.findByText("rss-reader")).toBeDefined();
  expect(app.screen.queryByText("Word Count")).toBeNull();
});

test("a link shows its plugin alone", async () => {
  network.list([release("word-count", "1.0.0"), release("rss-reader", "1.0.0")]);
  getDefaultStore().set(requestedMarketplacePluginAtom, "word-count");
  await openMarketplace();

  expect(await app.screen.findByText("Word Count")).toBeDefined();
  expect(app.screen.queryByText("rss-reader")).toBeNull();
});

test("a report goes to the relay with the plugin's version; one that fails keeps what was written", async () => {
  app.native.answer("plugin:app|version", "0.7.2");
  network.list([release("word-count", "1.0.0")]);
  await openMarketplace();
  await app.user.click(await app.screen.findByRole("button", { name: "Report Word Count" }));
  await app.screen.findByRole("dialog", { name: "Report Word Count" });
  await app.user.type(app.screen.getByRole("textbox", { name: "What happened" }), "It deletes notes");

  network.fail();
  await app.user.click(app.screen.getByRole("button", { name: "Send report" }));
  expect(await app.screen.findByText(/The report couldn’t be sent/)).toBeDefined();

  const reports: Array<{ path: string; body: unknown }> = [];
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    reports.push({ path: new URL(input).pathname, body: JSON.parse(init?.body as string) });
    return Response.json({ ok: true });
  }) as typeof fetch;
  await app.user.click(app.screen.getByRole("button", { name: "Send report" }));

  expect((await app.screen.findByRole("status")).textContent).toContain("Thanks. Your report was sent.");
  expect(reports).toMatchObject([
    {
      path: "/v1/plugin-reports",
      body: {
        pluginId: "word-count",
        pluginVersion: "1.0.0",
        reason: "harmful",
        details: "It deletes notes",
        contact: null,
        appVersion: "0.7.2",
      },
    },
  ]);
});
