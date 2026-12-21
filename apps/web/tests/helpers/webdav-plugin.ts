/**
 * The first-party WebDAV Sync plugin (`plugins/webdav-sync`) running in an
 * integration test as it runs in the app: its own source, activated in the
 * host's real sandbox Worker (`startPluginWorker`), registering its
 * `sync:transport` with the app's transport registry and reaching its server
 * through the host's network service. Its settings are the plugin's storage
 * and secret slots, which the settings page edits as in the app.
 *
 * The plugin's requests count against the host's per-minute network budget
 * (`services/network-transfer-budget`), which is process state: each test
 * gets a budget of its own, with the app's limits and a clock the test moves
 * (`advanceClock`), as each launch of the app starts with a fresh one.
 *
 * The plugin is on the host's list of installed plugins for the test's
 * lifetime (`setInstalledPlugins`), as the plugin host lists it at launch.
 *
 * What the Plugins panel adds around this — installing, the enabled flag in
 * the plugin list, updates — is the plugin host's lifecycle, covered by its
 * own integration tests (`PluginsPanel.integration.test.tsx`); turning the
 * plugin off here ends its sandbox as disabling does (`stop`).
 */
import { spyOn } from "bun:test";
import { act } from "react";
import manifestJson from "../../../../plugins/webdav-sync/manifest.json";
import type { InstalledPlugin } from "@/features/plugins";
import type { PluginManifest } from "@/features/plugins/lib/plugin-types";
import { startPluginWorker, type SandboxedPlugin } from "@/features/plugins/runtime/plugin-worker-host";
import { pluginStoragePrefix } from "@/features/plugins/runtime/context/helpers";
import { setInstalledPlugins } from "@/features/plugins/state/plugin-store";
import {
  NETWORK_TRANSFER_LIMITS,
  NetworkTransferBudget,
  networkTransferBudget,
} from "@/services/network-transfer-budget";
import { seedLocalKV } from "./local-kv";
import type { NativeShell } from "./native-shell";

export const WEBDAV_PLUGIN_ID = "webdav-sync";
export const webdavManifest = manifestJson as unknown as PluginManifest;

/** The plugin's source entry: the sandbox imports it as it imports a built bundle. */
const MODULE_URL = new URL("../../../../plugins/webdav-sync/src/index.ts", import.meta.url).href;

export type WebdavSettings = { serverUrl: string; username: string; basePath?: string };

export type WebdavPlugin = {
  /** The plugin as the settings page receives it from the plugin list. */
  readonly installed: InstalledPlugin;
  /** Whether its sandbox is running (activated, not turned off). */
  readonly running: boolean;
  /** Activates the plugin in a fresh sandbox (again, after `stop`). */
  start(): Promise<void>;
  /** Turns the plugin off: its sandbox ends and its transport leaves the registry. */
  stop(): Promise<void>;
  /** Moves the network budget's clock: a new window opens a minute on. */
  advanceClock(ms: number): void;
  /** Ends the test's plugin: turns it off and gives the process its network budget back. */
  release(): Promise<void>;
};

/** The settings form's stored values, as the plugin's storage holds them. */
export function seedWebdavSettings(settings: WebdavSettings | null): Promise<void> {
  return seedLocalKV({
    [`${pluginStoragePrefix(WEBDAV_PLUGIN_ID)}settings`]: settings === null ? null : JSON.stringify(settings),
  });
}

/**
 * Activates the plugin over `native`, which answers what activation asks the
 * store: the plugin's durable jobs to resume (none).
 */
export async function startWebdavPlugin(native: NativeShell): Promise<WebdavPlugin> {
  native.answer("durable_job_list", []);
  let now = 0;
  const budget = new NetworkTransferBudget(NETWORK_TRANSFER_LIMITS, () => now);
  const charge = spyOn(networkTransferBudget, "charge").mockImplementation((...args) => budget.charge(...args));
  let sandbox: SandboxedPlugin | null = null;
  const plugin: WebdavPlugin = {
    installed: { manifest: webdavManifest, enabled: true, builtin: true },
    get running() {
      return sandbox !== null;
    },
    async start() {
      if (sandbox) return;
      // Registering the transport updates the pages that list it: inside act.
      await act(async () => {
        const started = await startPluginWorker(webdavManifest, "1.0.0", [], { moduleUrl: MODULE_URL });
        started.promote();
        sandbox = started;
      });
    },
    async stop() {
      const running = sandbox;
      sandbox = null;
      // Its transport leaves the registry, which the open pages render: inside act.
      await act(async () => {
        await running?.terminate();
      });
    },
    advanceClock(ms) {
      now += ms;
    },
    async release() {
      await plugin.stop();
      charge.mockRestore();
      // Off the host's list again, and with it what the list recorded for this device.
      setInstalledPlugins([]);
    },
  };
  // On the host's list of installed plugins, as the plugin host puts it there
  // at launch: what its manifest keeps on this device is recorded from it.
  setInstalledPlugins([plugin.installed]);
  await plugin.start();
  return plugin;
}
