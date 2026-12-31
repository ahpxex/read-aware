/**
 * The plugin lifecycle owner: enumerate installed folders, start each enabled
 * plugin in its sandbox, and keep the installed-plugins atom truthful.
 * Desktop-only — in a plain browser (dev/Storybook) every function is a no-op.
 * A broken plugin records its error and stays inert; it must never take the app
 * down.
 *
 * Plugin CODE runs in a Worker (plugin-sandbox.worker.ts), not here. This
 * module only decides what may start and holds the handle for tearing it down.
 */
import { causalActor, type DomainActor } from "@/platform/domain-actor";
import {
  AppError,
  ERR_PLUGIN_INSTALL_BUSY,
  ERR_PLUGIN_UNINSTALL_INCOMPLETE,
  errorCode,
  toError,
} from "@read-aware/core";
import { getVersion } from "@tauri-apps/api/app";
import { getDefaultStore } from "jotai";
import { withContributionActivation } from "../state/contribution-activation";
import { isTauri } from "@/platform/environment";
import { withPluginDataUpdate, type PluginDataUpdate } from "@/platform/plugin-data-access";
import { PluginPreferencePublication } from "@/platform/plugin-preference-publication";
import { acceptPluginPreferencePublication } from "@/platform/roaming-preferences";
import { localKV } from "@/platform/local-store";
import { createLogger } from "@/platform/logger";
import { PluginManifestError, parseManifestJson } from "../lib/manifest";
import { clearPluginScheduleState } from "./plugin-scheduler";
import { publishRemindersProvider } from "./reminders-provider";
import type {
  InstalledPlugin,
  PluginBookAccess,
  PluginDisposable,
  PluginInstallSource,
  PluginManifest,
} from "../lib/plugin-types";
import {
  forgetPluginEnabled,
  forgetPluginInstallSource,
  installedPluginsAtom,
  pluginInstallsAtom,
  isPluginEnabled,
  markPluginsReady,
  persistPluginEnabled,
  persistPluginInstallSource,
  pluginInstallSource,
  setInstalledPlugins,
  setPluginsListFailure,
  updateInstalledPlugin,
} from "../state/installed-plugins";
import { getPluginBookAccess, persistPluginBookAccess, forgetPluginBookAccess } from "../state/plugin-book-access";
import { registerFontContribution, registerThemeContribution } from "../state/contributions";
import { forgetPluginSettingsPin } from "../lib/pinned-plugin-settings";
import { contributionKey } from "../lib/plugin-types";
import { pluginNameText } from "@/i18n/plugin-text";
import { toPluginRef } from "../lib/plugin-theme";
import {
  commitPluginCandidate,
  discardPluginCandidate,
  listPluginEntries,
  pluginCandidateModuleUrl,
  pluginDocsClear,
  pluginDocsSyncCollections,
  stagePluginFiles,
  stagePluginFromDir,
  stagePluginFromZip,
  uninstallPluginFiles,
  type PluginCandidateDiskEntry,
  type PluginFilePayload,
} from "./plugin-backend";
import { startPluginWorker, type SandboxedPlugin, type StartPluginWorkerOptions } from "./plugin-worker-host";
import { onAppEvent } from "@/platform/app-events";
import { recoverVirtualBookBindings, unbindVirtualBook } from "../lib/virtual-books";
import { runPluginUpdateTransaction } from "./plugin-update-transaction";
import { assertPluginManifestCanActivate } from "./plugin-manifest-readiness";
import { planPluginDataMigration } from "./plugin-data-migration";
import { PLUGIN_SCHEMA_KEY_PREFIX, pluginDataSchemaVersion } from "./plugin-data-snapshot";

import {
  beginPluginUpdate,
  acceptPluginUpdate,
  rollbackPluginUpdate,
  finishPluginUpdate,
  type PluginUpdateJournal,
} from "./plugin-update-journal";

const log = createLogger("plugins");

type ActivePlugin = {
  manifest: PluginManifest;
  sandbox: SandboxedPlugin;
  disposables: PluginDisposable[];
  candidateToken?: string;
  promoted: boolean;
};

const active = new Map<string, ActivePlugin>();
const activating = new Map<string, Promise<void>>();
const deactivating = new Map<string, Promise<void>>();
/** Disabled plugins whose files are being replaced; activation waits for them. */
const replacingFiles = new Map<string, Promise<unknown>>();
const changingBookAccess = new Set<string>();

function assertBookAccessNotChanging(id: string): void {
  if (changingBookAccess.has(id)) throw new AppError("plugin/data-busy", "Plugin book access is being changed");
}

/**
 * A plugin whose uninstall removed its files but not its data stays listed so
 * that uninstalling it again can finish; it has nothing left to run, so it
 * cannot be turned on or given other access meanwhile.
 */
function assertNotPartlyUninstalled(id: string): void {
  const plugin = getInstalled().find((entry) => entry.manifest.id === id);
  if (errorCode(plugin?.error) === ERR_PLUGIN_UNINSTALL_INCOMPLETE)
    throw new AppError(ERR_PLUGIN_UNINSTALL_INCOMPLETE, `"${id}" is partly uninstalled; uninstall it again to finish`);
}

function checkedBookAccess(grant: PluginBookAccess): PluginBookAccess {
  if (grant?.mode === "all" || grant?.mode === "current") return { mode: grant.mode };
  if (grant?.mode === "book" && typeof grant.bookId === "string" && grant.bookId.trim() && grant.bookId.length <= 512) {
    return { mode: "book", bookId: grant.bookId };
  }
  throw new AppError("plugin/invalid-input", "Invalid plugin book access");
}
let appVersion = "0.0.0";
let initialized = false;

function getInstalled(): InstalledPlugin[] {
  return getDefaultStore().get(installedPluginsAtom);
}

/**
 * Boot entry — enumerate plugin folders and activate the enabled ones. A
 * failed enumeration leaves the next call free to enumerate again.
 */
export async function initializePlugins(): Promise<void> {
  const origin = causalActor("system");
  if (!isTauri()) {
    // No plugin runtime in a plain browser — appearance fallbacks must not
    // keep waiting for contributions that will never register.
    markPluginsReady();
    return;
  }
  if (initialized) return;
  initialized = true;

  try {
    appVersion = await getVersion();
  } catch {
    // Advisory only — minAppVersion checks degrade to permissive.
  }

  let installed: InstalledPlugin[];
  try {
    installed = await readInstalledPlugins();
  } catch (error) {
    log.error("failed to enumerate installed plugins", error);
    // The failure is not remembered for the session: Settings → Plugins shows
    // it, and asking again (its retry) enumerates afresh.
    initialized = false;
    setPluginsListFailure(toError(error));
    // Nothing is registered until then; unblock appearance fallbacks.
    markPluginsReady();
    return;
  }
  setPluginsListFailure(null);

  try {
    const { listLibraryBooks } = await import("@/features/library/lib/library-db");
    await recoverVirtualBookBindings(listLibraryBooks);
  } catch (error) {
    log.error("virtual book binding recovery failed; registry preserved", error);
  }

  setInstalledPlugins(installed, origin);

  await Promise.all(
    installed
      .filter((plugin) => plugin.enabled && !plugin.error)
      .map((plugin) => activatePlugin(plugin.manifest, origin)),
  );
  markPluginsReady();
  // From here on the shell rings reminders only while a plugin provides them.
  publishRemindersProvider();

  // Any deletion path (shelf UI included) must release the virtual-book
  // binding, or the registry leaks dead entries.
  onAppEvent("book-removed", ({ bookId }) => unbindVirtualBook(bookId));

  // Fallback teardown for an uncoordinated exit — disposables run synchronously;
  // async deactivate() work races the process. The coordinated path is shutdownPlugins().
  window.addEventListener("pagehide", () => {
    for (const id of [...active.keys()]) void deactivatePlugin(id);
  });
}

/**
 * What a plugin listed without a readable manifest is shown as: its id. The
 * version is a stand-in the plugin never declared; `manifestUnread` keeps it
 * from being shown or reported.
 */
function placeholderManifest(id: string): PluginManifest {
  return { id, name: id, version: "0.0.0", schemaVersion: 1, requires: {} };
}

/**
 * The plugins on this device as the shell lists them, as Settings shows them:
 * each installed one with its saved state, a folder that cannot be read as
 * broken, and one whose uninstall removed its files but not its data as
 * partly uninstalled, so uninstalling it again finishes the job (its data
 * outlives a restart; it must not be orphaned once its files are gone).
 */
export async function readInstalledPlugins(): Promise<InstalledPlugin[]> {
  const entries = await listPluginEntries();
  const installed: InstalledPlugin[] = [];
  for (const entry of entries) {
    if ("filesRemoved" in entry) {
      installed.push({
        manifest: placeholderManifest(entry.id),
        manifestUnread: true,
        enabled: false,
        builtin: false,
        error: new AppError(ERR_PLUGIN_UNINSTALL_INCOMPLETE, `"${entry.id}" has no files but kept its data`),
      });
      continue;
    }
    try {
      const manifest = parseManifestJson(entry.manifest);
      if (manifest.id !== entry.id) {
        throw new PluginManifestError(`manifest.id "${manifest.id}" does not match folder name "${entry.id}"`);
      }
      let access: ReturnType<typeof getPluginBookAccess> | undefined;
      let accessError: Error | undefined;
      try {
        access = getPluginBookAccess(manifest.id);
      } catch (error) {
        accessError = toError(error);
      }
      installed.push({
        manifest,
        bookAccess: access?.grant,
        bookAccessSource: access?.source,
        error: accessError,
        enabled: isPluginEnabled(manifest.id, entry.builtin === true),
        builtin: entry.builtin === true,
        installSource: entry.builtin === true ? undefined : pluginInstallSource(manifest.id),
      });
    } catch (error) {
      // Keep the broken folder visible in settings instead of hiding it.
      installed.push({
        manifest: placeholderManifest(entry.id),
        manifestUnread: true,
        enabled: false,
        error: toError(error),
      });
    }
  }
  return installed;
}

/** Coordinated shutdown: quiesce every active plugin so Worker writes reach native storage
 * before the process ends. Failures are logged per plugin and never block the others. */
export async function shutdownPlugins(signal?: AbortSignal, origin: DomainActor = "system"): Promise<void> {
  origin = causalActor(origin);
  signal?.throwIfAborted();
  const results = await Promise.allSettled([...active.keys()].map((id) => deactivatePlugin(id, origin)));
  for (const result of results) if (result.status === "rejected") log.warn("plugin shutdown failed", result.reason);
}

/**
 * Start one plugin inside its sandbox; failures are recorded on its settings
 * entry. The plugin's code never enters this realm — `startPluginWorker` runs
 * it in a Worker and brokers everything through its permission-gated context.
 */
function activatePlugin(manifest: PluginManifest, origin: DomainActor = "system"): Promise<void> {
  origin = causalActor(origin);
  if (active.has(manifest.id)) return Promise.resolve();
  const pending = activating.get(manifest.id);
  // A start a deactivation already waits on ends stopped: this one starts
  // anew once that deactivation is done.
  if (pending && !deactivating.has(manifest.id)) return pending;
  assertBookAccessNotChanging(manifest.id);
  const work = (async () => {
    try {
      await deactivating.get(manifest.id);
      await replacingFiles.get(manifest.id)?.catch(() => {
        // The replacement reports its own failure; activation proceeds with whatever is installed.
      });
      // A file replacement may have landed while this activation waited.
      const current = getInstalled().find((plugin) => plugin.manifest.id === manifest.id)?.manifest ?? manifest;
      active.set(manifest.id, await startPluginInstance(current, { activationOrigin: origin }));
      updateInstalledPlugin(manifest.id, { error: undefined }, origin);
    } catch (error) {
      log.error(`activation of "${manifest.id}" failed`, error);
      updateInstalledPlugin(manifest.id, { error: toError(error) }, origin);
    }
  })();
  activating.set(manifest.id, work);
  void work.finally(() => {
    if (activating.get(manifest.id) === work) activating.delete(manifest.id);
  });
  return work;
}

function assertManifestCanActivate(manifest: PluginManifest): void {
  const installed = getInstalled().find((plugin) => plugin.manifest.id === manifest.id);
  assertPluginManifestCanActivate(manifest, { appVersion, builtin: installed?.builtin === true });
}

/**
 * Construct one fully healthy runtime instance or leave no registrations
 * behind. This is also the primitive used by the update candidate path.
 */
async function startPluginInstance(
  manifest: PluginManifest,
  options: StartPluginWorkerOptions & { deferPromotion?: boolean } = {},
  candidateToken?: string,
  dataUpdate?: PluginDataUpdate,
): Promise<ActivePlugin> {
  options = { ...options, activationOrigin: causalActor(options.activationOrigin ?? "system") };
  assertManifestCanActivate(manifest);
  PluginPreferencePublication.assertAvailable(manifest.id);
  const disposables: PluginDisposable[] = [];
  let sandbox: SandboxedPlugin | undefined;
  try {
    const { deferPromotion = false, ...workerOptions } = options;
    // Before the plugin's code runs, so that it finds its documents where this
    // version keeps them. An update's candidate starts beside the version it
    // replaces, whose place holds until that one has stopped.
    if (!deferPromotion) await withPluginDataUpdate(manifest.id, () => syncDeclaredCollections(manifest), dataUpdate);
    sandbox = await startPluginWorker(manifest, appVersion, disposables, {
      ...workerOptions,
      bookAccess: checkedBookAccess(workerOptions.bookAccess ?? getPluginBookAccess(manifest.id).grant),
    });
    await sandbox.checkHealth();
    const instance = { manifest, sandbox, disposables, candidateToken, promoted: false };
    if (!deferPromotion)
      await withPluginDataUpdate(
        manifest.id,
        async () => {
          const storedSchema = getPluginDataSchemaVersion(manifest.id);
          const journal = storedSchema === manifest.schemaVersion ? undefined : await beginPluginUpdate(manifest.id);
          const publication = journal ? PluginPreferencePublication.begin(manifest.id, journal.baseline.kv) : undefined;
          try {
            await migratePluginInstance(
              instance,
              journal ? pluginDataSchemaVersion(journal.baseline.schema) : storedSchema,
            );
            promotePluginInstance(instance);
            if (journal) {
              const accepted = await acceptPluginUpdate(journal);
              publication?.rebase(accepted.accepted!.kv);
            }
            if (publication) await acceptPluginPreferencePublication(publication);
            if (journal) await finishPluginUpdate(journal);
          } catch (error) {
            // A teardown failure must not restore under a possibly live writer.
            try {
              await instance.sandbox.terminate(options.activationOrigin);
              if (journal) await rollbackPluginUpdate(journal);
              publication?.rollback();
            } catch (recoveryError) {
              publication?.quarantine();
              throw recoveryError;
            }
            throw error;
          }
        },
        dataUpdate,
      );
    return instance;
  } catch (error) {
    // Quiesce the Worker before closing the scope's write gate: messages
    // already issued by the plugin must reach the host's durable-write drain.
    await sandbox?.terminate(options.activationOrigin).catch((terminateError) => {
      log.error(`activation sandbox rollback for "${manifest.id}" failed`, terminateError);
    });
    for (const disposable of [...disposables].reverse()) {
      try {
        disposable.dispose();
      } catch (disposeError) {
        log.error(`activation rollback for "${manifest.id}" failed`, disposeError);
      }
    }
    throw error;
  }
}

function promotePluginInstance(instance: ActivePlugin): void {
  if (instance.promoted) return;
  withContributionActivation(() => {
    registerManifestContributions(instance.manifest, instance.sandbox);
    instance.sandbox.promote();
    instance.promoted = true;
  });
}

/**
 * Register the manifest's declarative contributions (validated by
 * `parseManifestJson`). A theme typography default naming the plugin's own
 * font (`plugin:<fontId>`) is expanded here to the full stored ref, so
 * everything downstream sees one ref shape.
 */
function registerManifestContributions(manifest: PluginManifest, sandbox: SandboxedPlugin): void {
  for (const font of manifest.fonts ?? []) {
    sandbox.stageHostContribution((source) =>
      registerFontContribution(
        {
          ...font,
          key: contributionKey(manifest.id, font.id),
          pluginId: manifest.id,
          pluginName: pluginNameText(manifest),
        },
        source,
      ),
    );
  }
  for (const theme of manifest.themes ?? []) {
    const typography = theme.reader?.typography;
    const fontFamily = typography?.fontFamily;
    const expanded =
      fontFamily && /^plugin:[a-z0-9][a-z0-9-]*$/.test(fontFamily)
        ? toPluginRef(manifest.id, fontFamily.slice("plugin:".length))
        : fontFamily;
    sandbox.stageHostContribution((source) =>
      registerThemeContribution(
        {
          ...theme,
          reader: theme.reader && {
            ...theme.reader,
            typography: typography && { ...typography, fontFamily: expanded },
          },
          key: contributionKey(manifest.id, theme.id),
          pluginId: manifest.id,
          pluginName: pluginNameText(manifest),
        },
        source,
      ),
    );
  }
}

/**
 * Dispose every contribution, then tear the plugin's realm down. A start
 * still in progress is waited for and then stopped, so it cannot finish
 * after this and leave the plugin running.
 */
function deactivatePlugin(id: string, origin: DomainActor = "system"): Promise<void> {
  const pending = deactivating.get(id);
  if (pending) return pending;
  origin = causalActor(origin);
  const starting = activating.get(id);
  let work: Promise<void>;
  if (starting) {
    // An activation records its own failure and never rejects.
    work = starting.then(() => {
      const started = active.get(id);
      if (!started) return;
      active.delete(id);
      return stopPluginInstance(started, origin);
    });
  } else {
    const entry = active.get(id);
    if (!entry) return Promise.resolve();
    active.delete(id);
    work = stopPluginInstance(entry, origin);
  }
  deactivating.set(id, work);
  const release = () => {
    if (deactivating.get(id) === work) deactivating.delete(id);
  };
  // Failed teardown remains a barrier: a retry must not start a new realm
  // over an old writer whose termination was never confirmed.
  void work.then(release, () => {});
  return work;
}

async function stopPluginInstance(entry: ActivePlugin, origin: DomainActor): Promise<void> {
  const id = entry.manifest.id;
  try {
    await entry.sandbox.terminate(origin);
  } finally {
    for (const disposable of [...entry.disposables].reverse()) {
      try {
        disposable.dispose();
      } catch (error) {
        log.error(`dispose from "${id}" failed`, error);
      }
    }
    if (entry.candidateToken) {
      await discardPluginCandidate(entry.candidateToken).catch((error) => {
        log.warn(`candidate cleanup for "${id}" failed`, error);
      });
    }
  }
}

/** Settings toggle — persists, then (de)activates immediately, no restart. */
export async function setPluginEnabled(id: string, enabled: boolean, origin: DomainActor = "user"): Promise<void> {
  origin = causalActor(origin);
  assertBookAccessNotChanging(id);
  assertNotPartlyUninstalled(id);
  persistPluginEnabled(id, enabled, origin);
  updateInstalledPlugin(id, { enabled, error: undefined }, origin);
  if (enabled) {
    const plugin = getInstalled().find((entry) => entry.manifest.id === id);
    if (plugin) await activatePlugin(plugin.manifest, origin);
  } else {
    await deactivatePlugin(id, origin);
  }
}

/** Stops a turned-on plugin and starts it anew, for a change in what may run. */
export async function restartPlugin(id: string, origin: DomainActor = "system"): Promise<void> {
  origin = causalActor(origin);
  await deactivatePlugin(id, origin);
  const plugin = getInstalled().find((entry) => entry.manifest.id === id);
  if (plugin?.enabled) await activatePlugin(plugin.manifest, origin);
}

/** Change authority only after the old realm and its writes have drained. */
export async function updatePluginBookAccess(
  id: string,
  input: PluginBookAccess,
  origin: DomainActor = "user",
): Promise<void> {
  origin = causalActor(origin);
  const grant = checkedBookAccess(input);
  assertBookAccessNotChanging(id);
  assertNotPartlyUninstalled(id);
  const plugin = getInstalled().find((entry) => entry.manifest.id === id);
  if (!plugin) throw new AppError("plugin/invalid-input", "Plugin is not installed");
  changingBookAccess.add(id);
  try {
    await activating.get(id);
    await withPluginDataUpdate(id, async (scope) => {
      await deactivatePlugin(id, origin);
      await persistPluginBookAccess(id, grant, origin);
      updateInstalledPlugin(id, { bookAccess: grant, bookAccessSource: "user", error: undefined }, origin);
      if (plugin.enabled)
        active.set(
          id,
          await startPluginInstance(plugin.manifest, { bookAccess: grant, activationOrigin: origin }, undefined, scope),
        );
    });
  } catch (error) {
    updateInstalledPlugin(id, { error: toError(error) }, origin);
    throw error;
  } finally {
    changingBookAccess.delete(id);
  }
}

function parseCandidate(entry: PluginCandidateDiskEntry): PluginManifest {
  const manifest = parseManifestJson(entry.manifest);
  if (manifest.id !== entry.id) {
    throw new PluginManifestError(`manifest.id "${manifest.id}" does not match folder name "${entry.id}"`);
  }
  return manifest;
}

function getPluginDataSchemaVersion(id: string): number | null {
  return pluginDataSchemaVersion(localKV.getItem(PLUGIN_SCHEMA_KEY_PREFIX + id));
}

async function setPluginDataSchemaVersion(id: string, version: number | null): Promise<void> {
  const key = PLUGIN_SCHEMA_KEY_PREFIX + id;
  if (version == null) await localKV.removeItemAsync(key);
  else await localKV.setItemAsync(key, String(version));
}

/** Synced documents move with the version that declares them (`syncedCollections`). */
function syncDeclaredCollections(manifest: PluginManifest): Promise<void> {
  return pluginDocsSyncCollections(manifest.id, manifest.syncedCollections ?? []);
}

async function migratePluginInstance(instance: ActivePlugin, storedVersion: number | null): Promise<void> {
  const target = instance.manifest.schemaVersion;
  const migration = planPluginDataMigration({
    storedVersion,
    targetVersion: target,
    hasMigration: instance.sandbox.hasMigration,
  });
  if (migration) await instance.sandbox.migrate(migration);
  await setPluginDataSchemaVersion(instance.manifest.id, target);
}

async function restartPreviousInstance(
  previous: ActivePlugin,
  dataUpdate: PluginDataUpdate,
  origin: DomainActor,
): Promise<void> {
  const restored = await startPluginInstance(previous.manifest, { activationOrigin: origin }, undefined, dataUpdate);
  active.set(previous.manifest.id, restored);
}

/** Best-effort discard after an install/update already failed. The original
 * failure is what the caller reports; a discard failure leaves the candidate
 * staged and is logged rather than masking that error. */
async function discardCandidateAfterFailure(token: string): Promise<void> {
  await discardPluginCandidate(token).catch((error) => log.warn("Failed candidate cleanup failed", error));
}

/**
 * Blue-green install/update: activate and probe the staged candidate while the
 * previous version still owns the durable on-disk slot. Only then commit the
 * candidate, switch runtime ownership, and retire the previous sandbox.
 */
async function applyCandidate(
  entry: PluginCandidateDiskEntry,
  requestedGrant: PluginBookAccess | undefined,
  origin: DomainActor,
  source: PluginInstallSource,
): Promise<InstalledPlugin> {
  origin = causalActor(origin);
  let manifest: PluginManifest;
  let previousAccess: ReturnType<typeof getPluginBookAccess>;
  let grant: PluginBookAccess;
  try {
    manifest = parseCandidate(entry);
    assertBookAccessNotChanging(manifest.id);
    previousAccess = getPluginBookAccess(manifest.id);
    grant = checkedBookAccess(requestedGrant ?? previousAccess.grant);
  } catch (error) {
    await discardCandidateAfterFailure(entry.token);
    throw error;
  }
  let grantPersisted = false;
  const existing = getInstalled().find((plugin) => plugin.manifest.id === manifest.id);

  if (existing?.builtin) {
    await discardCandidateAfterFailure(entry.token);
    throw new Error(`"${manifest.id}" is a built-in plugin and cannot be replaced`);
  }

  const previous = active.get(manifest.id);
  let journal: PluginUpdateJournal | undefined;
  let recovered = false;
  const recoverJournal = async () => {
    if (journal && !recovered) {
      await rollbackPluginUpdate(journal);
      recovered = true;
    }
    publication?.rollback();
    if (grantPersisted) {
      if (previousAccess.source === "legacy-domain") await forgetPluginBookAccess(manifest.id, origin);
      else await persistPluginBookAccess(manifest.id, previousAccess.grant, origin);
      grantPersisted = false;
    }
  };
  let publication: PluginPreferencePublication | undefined;
  let accepted = false;
  let candidateRuntimeError: string | undefined;
  let committed: Awaited<ReturnType<typeof commitPluginCandidate>> | undefined;
  let previousQuiesced = false;
  const plugin: InstalledPlugin = {
    manifest,
    enabled: true,
    bookAccess: grant,
    bookAccessSource: requestedGrant ? "user" : previousAccess.source,
    installSource: source,
  };

  let entered = false;
  await withPluginDataUpdate(manifest.id, async (dataUpdate) => {
    entered = true;
    // With no version here yet, documents this one syncs may already have come
    // from another device, and its code may read them as it starts.
    if (!existing) await syncDeclaredCollections(manifest);
    await runPluginUpdateTransaction<ActivePlugin>({
      startCandidate: () =>
        startPluginInstance(
          manifest,
          {
            activationOrigin: origin,
            moduleUrl: pluginCandidateModuleUrl(entry.token, manifest.main ?? "main.js"),
            instanceId: `${manifest.id}@candidate:${entry.token}`,
            bookAccess: grant,
            onRuntimeError: (message, source) => {
              if (accepted)
                updateInstalledPlugin(manifest.id, { error: new AppError("plugin/unavailable", message) }, source);
              else candidateRuntimeError = message;
            },
            deferPromotion: true,
          },
          entry.token,
        ),
      verifyCandidate: () => {
        if (candidateRuntimeError) throw new Error(candidateRuntimeError);
      },
      commitFiles: async () => {
        if (!journal) throw new Error("plugin update has no durable baseline");
        committed = await commitPluginCandidate(entry.token, journal.updateId);
      },
      verifyCommit: () => {
        if (!committed) throw new Error("plugin candidate was not committed");
        const committedManifest = parseManifestJson(committed.manifest);
        if (committed.id !== manifest.id || committedManifest.version !== manifest.version) {
          throw new Error("committed plugin candidate does not match the health-checked version");
        }
        if (candidateRuntimeError) throw new Error(candidateRuntimeError);
      },
      quiescePrevious: async () => {
        if (!previous) return;
        previousQuiesced = true;
        if (active.get(manifest.id) === previous) active.delete(manifest.id);
        await stopPluginInstance(previous, origin);
      },
      snapshotData: async () => {
        journal = await beginPluginUpdate(manifest.id, entry.token);
        publication = PluginPreferencePublication.begin(manifest.id, journal.baseline.kv);
      },
      migrateCandidate: async (next) => {
        if (!journal) throw new Error("plugin update has no rollback baseline");
        await syncDeclaredCollections(manifest);
        return migratePluginInstance(next, pluginDataSchemaVersion(journal.baseline.schema));
      },
      promoteCandidate: (next) => promotePluginInstance(next),
      accept: async (next) => {
        if (!journal) throw new Error("plugin update has no durable baseline");
        if (requestedGrant) {
          await persistPluginBookAccess(manifest.id, grant, origin);
          grantPersisted = true;
        }
        const decision = await acceptPluginUpdate(journal);
        publication?.rebase(decision.accepted!.kv);
        active.set(manifest.id, next);
        setInstalledPlugins(
          [...getInstalled().filter((installed) => installed.manifest.id !== manifest.id), plugin],
          origin,
        );
        persistPluginEnabled(manifest.id, true, origin);
        persistPluginInstallSource(manifest.id, source, origin);
        accepted = true;
      },
      retirePrevious: async () => {
        if (previous && !previousQuiesced) await stopPluginInstance(previous, origin);
      },
      cleanupCandidate: async (next) => {
        if (active.get(manifest.id) === next) active.delete(manifest.id);
        if (next) await stopPluginInstance(next, origin);
        else await discardPluginCandidate(entry.token);
      },
      rollbackFiles: recoverJournal,
      restoreData: recoverJournal,
      restartPrevious: async () => {
        // Also release a baseline taken before a failed file switch (no migration).
        await recoverJournal();
        if (previous && previousQuiesced) await restartPreviousInstance(previous, dataUpdate, origin);
      },
    }).catch((error) => {
      // Successful restoration/restart already released its scope. A retained
      // scope denotes unsafe recovery; never let catch-up publish that data.
      publication?.quarantine();
      throw error;
    });
    if (publication) await acceptPluginPreferencePublication(publication);
    if (journal) await finishPluginUpdate(journal);
  }).catch(async (error) => {
    if (!entered)
      await discardPluginCandidate(entry.token).catch((cleanup) =>
        log.warn("Rejected candidate cleanup failed", cleanup),
      );
    throw error;
  });

  return plugin;
}

export type PreparedPluginInstall = {
  manifest: PluginManifest;
  /** Installs the staged plugin; `claim` when the install already holds it (`withPluginInstall`). */
  complete(grant?: PluginBookAccess, claim?: PluginInstallClaim): Promise<InstalledPlugin>;
  discard(): Promise<void>;
};

function preparedCandidate(entry: PluginCandidateDiskEntry): PreparedPluginInstall {
  const manifest = parseCandidate(entry);
  let consumed = false;
  return {
    manifest,
    async complete(grant?: PluginBookAccess, claim?: PluginInstallClaim) {
      if (consumed) throw new Error("plugin candidate has already been consumed");
      consumed = true;
      return withPluginInstall(manifest.id, () => applyCandidate(entry, grant, "user", "local"), claim);
    },
    async discard() {
      if (consumed) return;
      consumed = true;
      await discardPluginCandidate(entry.token);
    },
  };
}

async function prepareStagedCandidate(staged: Promise<PluginCandidateDiskEntry>): Promise<PreparedPluginInstall> {
  const entry = await staged;
  try {
    return preparedCandidate(entry);
  } catch (error) {
    await discardCandidateAfterFailure(entry.token);
    throw error;
  }
}

/** One install or update of one plugin in progress (`withPluginInstall`). */
export type PluginInstallClaim = { readonly pluginId: string };
const installClaims = new Map<string, PluginInstallClaim>();

/**
 * Runs one install or update of plugin `id`, from its first step (fetching
 * the release, asking for consent) to its last, refusing another of the same
 * plugin meanwhile (`plugin/install-busy`), whichever view or check asks. The
 * plugins in progress are published to `pluginInstallsAtom`. A step inside the
 * operation passes the claim on as `existing`.
 */
export async function withPluginInstall<T>(
  id: string,
  operation: (claim: PluginInstallClaim) => Promise<T>,
  existing?: PluginInstallClaim,
): Promise<T> {
  if (existing) {
    if (existing.pluginId !== id || installClaims.get(id) !== existing)
      throw new AppError(ERR_PLUGIN_INSTALL_BUSY, `The install claim of "${existing.pluginId}" is not current`);
    return operation(existing);
  }
  if (installClaims.has(id)) throw new AppError(ERR_PLUGIN_INSTALL_BUSY, `"${id}" is already being installed`);
  const claim: PluginInstallClaim = { pluginId: id };
  installClaims.set(id, claim);
  getDefaultStore().set(pluginInstallsAtom, new Set(installClaims.keys()));
  try {
    return await operation(claim);
  } finally {
    installClaims.delete(id);
    getDefaultStore().set(pluginInstallsAtom, new Set(installClaims.keys()));
  }
}

/** Stage a local folder before the consent gate; it is inert until complete. */
export async function preparePluginInstall(srcDir: string): Promise<PreparedPluginInstall> {
  return prepareStagedCandidate(stagePluginFromDir(srcDir));
}

/** Stage a zip before the consent gate; it is inert until complete. */
export async function preparePluginZipInstall(zipPath: string): Promise<PreparedPluginInstall> {
  return prepareStagedCandidate(stagePluginFromZip(zipPath));
}

/**
 * Install (or replace) from fetched file contents (the marketplace path),
 * under the consented book grant. Replacing a plugin the user turned off
 * keeps it off: its files are replaced without starting it.
 */
export async function installPluginFiles(
  id: string,
  files: PluginFilePayload[],
  grant?: PluginBookAccess,
  origin: DomainActor = "user",
  claim?: PluginInstallClaim,
): Promise<InstalledPlugin> {
  origin = causalActor(origin);
  return withPluginInstall(
    id,
    async () => {
      const entry = await stagePluginFiles(id, files);
      const installed = getInstalled().find((plugin) => plugin.manifest.id === id);
      if (installed && !installed.builtin && !installed.enabled)
        return replaceDisabledPluginFiles(entry, origin, grant);
      return applyCandidate(entry, grant, origin, "marketplace");
    },
    claim,
  );
}

/**
 * Update an installed plugin from fetched marketplace files without changing
 * whether it runs, keeping its book access, and record its marketplace origin. An enabled plugin goes through the
 * blue-green transaction; a disabled one only has its files replaced, so code
 * the user turned off never starts — its data migrates on next activation.
 */
export async function updatePluginFiles(
  id: string,
  files: PluginFilePayload[],
  origin: DomainActor = "system",
  claim?: PluginInstallClaim,
): Promise<InstalledPlugin> {
  origin = causalActor(origin);
  return withPluginInstall(
    id,
    async () => {
      if (!getInstalled().some((plugin) => plugin.manifest.id === id)) {
        throw new AppError("plugin/invalid-argument", `"${id}" is not installed`);
      }
      const entry = await stagePluginFiles(id, files);
      const installed = getInstalled().find((plugin) => plugin.manifest.id === id);
      if (installed?.enabled) return applyCandidate(entry, undefined, origin, "marketplace");
      return replaceDisabledPluginFiles(entry, origin);
    },
    claim,
  );
}

async function replaceDisabledPluginFiles(
  entry: PluginCandidateDiskEntry,
  origin: DomainActor,
  requestedGrant?: PluginBookAccess,
): Promise<InstalledPlugin> {
  let manifest: PluginManifest;
  let grant: PluginBookAccess | undefined;
  try {
    manifest = parseCandidate(entry);
    assertBookAccessNotChanging(manifest.id);
    assertManifestCanActivate(manifest);
    grant = requestedGrant && checkedBookAccess(requestedGrant);
  } catch (error) {
    await discardCandidateAfterFailure(entry.token);
    throw error;
  }
  const replacement = withPluginDataUpdate(manifest.id, () =>
    commitDisabledReplacement(entry, manifest, origin, grant),
  );
  replacingFiles.set(manifest.id, replacement);
  try {
    return await replacement;
  } finally {
    if (replacingFiles.get(manifest.id) === replacement) replacingFiles.delete(manifest.id);
    // Commit copies the candidate; with no Worker holding it, release it now.
    await discardPluginCandidate(entry.token).catch((error) => log.warn("Plugin candidate cleanup failed", error));
  }
}

/**
 * Commit a disabled plugin's replacement files. A consented update brings the
 * grant the user approved; it is saved with the files and restored with them
 * when the replacement fails.
 */
async function commitDisabledReplacement(
  entry: PluginCandidateDiskEntry,
  manifest: PluginManifest,
  origin: DomainActor,
  grant?: PluginBookAccess,
): Promise<InstalledPlugin> {
  const current = getInstalled().find((plugin) => plugin.manifest.id === manifest.id);
  if (!current || current.builtin || current.enabled || active.has(manifest.id) || activating.has(manifest.id)) {
    throw new AppError("plugin/data-busy", "Plugin state changed before its files were replaced");
  }
  // A malformed saved grant fails closed here, before anything is replaced.
  const previousAccess = grant ? getPluginBookAccess(manifest.id) : undefined;
  const journal = await beginPluginUpdate(manifest.id, entry.token);
  let grantPersisted = false;
  try {
    const committed = await commitPluginCandidate(entry.token, journal.updateId);
    if (committed.id !== manifest.id || parseManifestJson(committed.manifest).version !== manifest.version) {
      throw new Error("committed plugin candidate does not match the staged version");
    }
    if (grant) {
      await persistPluginBookAccess(manifest.id, grant, origin);
      grantPersisted = true;
    }
    // Nothing ran, so the data is the baseline; accepting closes the journal.
    await acceptPluginUpdate(journal);
  } catch (error) {
    await rollbackPluginUpdate(journal);
    if (grantPersisted && previousAccess) {
      if (previousAccess.source === "legacy-domain") await forgetPluginBookAccess(manifest.id, origin);
      else await persistPluginBookAccess(manifest.id, previousAccess.grant, origin);
    }
    throw error;
  }
  await finishPluginUpdate(journal);
  persistPluginInstallSource(manifest.id, "marketplace", origin);
  // Patch only what the files changed: the user may have enabled the plugin
  // meanwhile (that activation waits for this replacement, then starts it).
  const patch: Partial<InstalledPlugin> = {
    manifest,
    installSource: "marketplace",
    error: undefined,
    ...(grant ? { bookAccess: grant, bookAccessSource: "user" as const } : {}),
  };
  let updated: InstalledPlugin = { ...current, ...patch };
  setInstalledPlugins(
    getInstalled().map((plugin) => {
      if (plugin.manifest.id !== manifest.id) return plugin;
      updated = { ...plugin, ...patch };
      return updated;
    }),
    origin,
  );
  return updated;
}

/**
 * Remove the plugin's files. Its KV storage is deliberately kept (settings
 * survive a reinstall), and so are the documents of its synced collections,
 * unless `removeSyncedDocuments` removes those on every device; its other
 * DOCUMENT collections are wiped: their declared lifecycle is the plugin's
 * own. Until its files are removed nothing
 * is uninstalled: a failure before that starts a plugin that was on again.
 */
export async function uninstallPlugin(
  id: string,
  origin: DomainActor = "user",
  { removeSyncedDocuments = false }: { removeSyncedDocuments?: boolean } = {},
): Promise<void> {
  origin = causalActor(origin);
  assertBookAccessNotChanging(id);
  const target = getInstalled().find((entry) => entry.manifest.id === id);
  if (target?.builtin) throw new Error(`"${id}" is a built-in plugin`);
  let filesRemoved = false;
  try {
    await withPluginDataUpdate(id, async () => {
      await deactivatePlugin(id, origin);
      await clearPluginScheduleState(id);
      await uninstallPluginFiles(id);
      filesRemoved = true;
      await pluginDocsClear(id, removeSyncedDocuments).catch((error) => {
        log.error(`private data wipe for "${id}" failed`, error);
        throw error;
      });
      forgetPluginEnabled(id, origin);
      forgetPluginInstallSource(id, origin);
      await forgetPluginSettingsPin(id, origin);
      await forgetPluginBookAccess(id, origin);
      setInstalledPlugins(
        getInstalled().filter((entry) => entry.manifest.id !== id),
        origin,
      );
    });
  } catch (error) {
    const current = getInstalled().find((entry) => entry.manifest.id === id);
    if (!filesRemoved) {
      // After the data update the removal held, so the restart can take its own.
      if (current?.enabled) await activatePlugin(current.manifest, origin);
    } else if (current) {
      // Its files are gone, so it is stopped for good; only its data is left.
      // It stays listed, as not running and why, so uninstalling it again
      // finishes the job; it is never shown as installed and running.
      updateInstalledPlugin(
        id,
        {
          enabled: false,
          error: new AppError(ERR_PLUGIN_UNINSTALL_INCOMPLETE, `"${id}" lost its files but kept its data`, {
            cause: error,
          }),
        },
        origin,
      );
    }
    throw error;
  }
}
