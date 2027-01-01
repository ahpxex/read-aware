import { copyEventCause, stampEventCause, actorOrigin, type DomainActor } from "@/platform/domain-actor";
import type {
  SettingCatalogEntry,
  SettingChange,
  SettingReadResult,
  SettingValue,
  SettingsAccessPolicy,
  SettingsChangedEvent,
  SettingsQuery,
  SettingsQueryTarget,
  SettingsSnapshot,
  SettingsUpdateResult,
  SettingsObservation,
  ReadingSettingsReset,
  SettingsOptionsQuery,
  SettingsOptionsPage,
} from "@read-aware/core";
import { AppError, ERR_DESKTOP_ONLY, validateSettingsOptionsQuery } from "@read-aware/core";
import { listSystemFonts } from "@/features/settings/lib/system-fonts";
import { listUserFonts } from "../fonts";
import { desktopStartup } from "@/platform/desktop-startup";
import { isFontSetting, systemFontOptions, userFontOptions } from "./font-options";
import { DynamicOptionsCache } from "./dynamic-options";
import { pluginOptionSource } from "./plugin-option-source";
import { onAppEvent } from "@/platform/app-events";
import { readingResetPaths, resetReadingDraft } from "./reading-reset";
import { getDefaultStore } from "jotai";
import { createLogger } from "@/platform/logger";
import {
  aiPreferencesAtom,
  appSettingsAtom,
  generalSettingsAtom,
  shelfViewAtom,
  shortcutBindingsAtom,
  contentTypographyAtom,
  readerOverridesAtom,
  readerBookLanguagesAtom,
  readerPreferencesAtom,
  pageTurnSettingsAtom,
  headerFooterSettingsAtom,
  selectionSettingsAtom,
} from "@/state/ui";
import { menuConfigAtom } from "@/features/menus/state/menu-config";
import { agentVisiblePluginSettings, readPluginSettingsValues } from "@/features/plugins/lib/plugin-settings";
import {
  composerActionsAtom,
  headerActionsAtom,
  pluginFontsAtom,
  pluginThemesAtom,
  selectionActionsAtom,
  installedPluginsAtom,
  readerStatusAtom,
  blocksAtom,
  shelfFacetsAtom,
  textUnitReaderModeAtom,
} from "@/features/plugins/runtime";
import { getAIConfig } from "@/features/ai/lib/ai-config";
import { withPluginDataWrites } from "@/platform/plugin-data-access";
import { commitSettingsDraft } from "./persistence";
import { afterSettingsWrites, initializeSettingsObservation, settingsObservation } from "./observation-sources";
import { getDefaultMarkColor } from "@/features/annotations/lib/annotation-prefs";
import { getUpdateChannel } from "@/platform/update-channel";
import { shortcutEnvironmentAtom } from "@/features/settings/state/shortcut-state";
import { applySettingChangesToDraft, settingsSnapshotFromDraft, type SettingsDraft } from "./catalog-runtime";
import { settled } from "@/platform/write-settlement";
import { getTextServices } from "@/platform/text-services";
import { getSavedQuestions } from "../saved-questions";

/** Settings with a desktop shell side effect: read-only elsewhere, and a write rejects there. */
const DESKTOP_ONLY_PATHS: ReadonlySet<string> = new Set(["general.launchAtStartup", "general.keepRunningInBackground"]);
const log = createLogger("settings-domain");
const dynamicOptions = new DynamicOptionsCache((error) => log.warn("Dynamic setting options failed", error));
onAppEvent("plugin-storage-changed", ({ pluginId }) => dynamicOptions.invalidate(pluginId));
const listeners = new Set<(event: SettingsChangedEvent) => unknown>();

const FULL_ACCESS: SettingsAccessPolicy = {
  discover: ["*"],
  read: ["*"],
  write: ["*"],
};

/** `*` matches every path, `a.*` every path under `a.`, anything else itself. */
export function matchesSettingsPath(pattern: string, path: string): boolean {
  if (pattern === "*") return true;
  if (pattern.endsWith(".*")) {
    return path.startsWith(pattern.slice(0, -1));
  }
  return pattern === path;
}

/** The patterns granting `operation`: write also grants read and discover, read also grants discover. */
export function settingsAccessPatterns(
  policy: SettingsAccessPolicy,
  operation: "discover" | "read" | "write",
): string[] {
  return [
    ...(policy[operation] ?? []),
    ...(operation === "discover" ? (policy.read ?? []) : []),
    ...(operation !== "write" ? (policy.write ?? []) : []),
  ];
}

function canAccess(policy: SettingsAccessPolicy, operation: "discover" | "read" | "write", path: string): boolean {
  return settingsAccessPatterns(policy, operation).some((pattern) => matchesSettingsPath(pattern, path));
}

function actorPolicy(origin: DomainActor, policy: SettingsAccessPolicy | undefined): SettingsAccessPolicy {
  if (policy) return policy;
  return actorOrigin(origin).startsWith("plugin:") ? {} : FULL_ACCESS;
}

function readDraft(): SettingsDraft {
  const store = getDefaultStore();
  return {
    general: store.get(generalSettingsAtom),
    shelf: store.get(shelfViewAtom),
    shortcuts: { bindings: store.get(shortcutBindingsAtom), ...store.get(shortcutEnvironmentAtom) },
    appearance: store.get(appSettingsAtom),
    reading: store.get(readerPreferencesAtom),
    readerOverrides: store.get(readerOverridesAtom),
    pageTurn: store.get(pageTurnSettingsAtom),
    selection: store.get(selectionSettingsAtom),
    headerFooter: store.get(headerFooterSettingsAtom),
    bookLanguages: store.get(readerBookLanguagesAtom),
    contentTypography: store.get(contentTypographyAtom),
    defaultMarkColor: getDefaultMarkColor(),
    updateChannel: getUpdateChannel(),
    aiPreferences: store.get(aiPreferencesAtom),
    aiConfig: getAIConfig(),
    pluginThemes: store.get(pluginThemesAtom),
    pluginFonts: store.get(pluginFontsAtom),
    readerStatus: store.get(readerStatusAtom),
    shelfFacets: store.get(shelfFacetsAtom),
    shelfLayouts: store.get(blocksAtom).filter(({ places }) => places.includes("shelf.wall:instead")),
    menus: {
      config: store.get(menuConfigAtom),
      sources: {
        headerActions: store.get(headerActionsAtom),
        selectionActions: store.get(selectionActionsAtom),
        composerActions: store.get(composerActionsAtom),
        textUnitReaderMode: store.get(textUnitReaderModeAtom),
        textServices: getTextServices(),
        questions: getSavedQuestions(),
      },
    },
    pluginSettings: readPluginSettingsDraft(),
  };
}

function readPluginSettingsDraft(): SettingsDraft["pluginSettings"] {
  const declared = agentVisiblePluginSettings(getDefaultStore().get(installedPluginsAtom));
  return {
    declared,
    values: Object.fromEntries(declared.map((plugin) => [plugin.pluginId, readPluginSettingsValues(plugin.pluginId)])),
  };
}

function settingsSnapshot(query?: SettingsQuery): SettingsSnapshot {
  return { ...settingsSnapshotFromDraft(readDraft(), query), revision: settingsObservation.revision };
}

async function visibleSnapshot(policy: SettingsAccessPolicy, query?: SettingsQuery): Promise<SettingsSnapshot> {
  const snapshot = filterSnapshot(policy, settingsSnapshot(query));
  const startup = snapshot.settings.find((setting) => setting.path === "general.launchAtStartup");
  if (startup) startup.value = desktopStartup.supported() ? await desktopStartup.read() : false;
  return snapshot;
}

function filterSnapshot(policy: SettingsAccessPolicy, snapshot: SettingsSnapshot): SettingsSnapshot {
  return {
    ...snapshot,
    settings: snapshot.settings
      .filter((setting) => canAccess(policy, "read", setting.path))
      .map((setting) => ({
        ...setting,
        writable:
          setting.writable &&
          canAccess(policy, "write", setting.path) &&
          (!DESKTOP_ONLY_PATHS.has(setting.path) || desktopStartup.supported()),
        ...(setting.shortcut
          ? {
              shortcut: {
                ...setting.shortcut,
                conflicts: setting.shortcut.conflicts.filter((path) => canAccess(policy, "read", path)),
              },
            }
          : {}),
      })),
    overrides: snapshot.overrides
      .map((override) => ({
        ...override,
        paths: override.paths.filter((path) => canAccess(policy, "read", path)),
      }))
      .filter((override) => override.paths.length > 0),
  };
}

/**
 * The OS startup registration a settings write starts from. Changing it needs
 * the OS state, so an unreadable registration refuses that write. Any other
 * write keeps the stored preference instead: the shell then leaves the
 * registration alone, and one OS read failing does not block the language or
 * any other setting.
 */
async function registeredStartup(stored: boolean, changing: boolean): Promise<boolean> {
  if (!desktopStartup.supported()) return false;
  if (changing) return desktopStartup.read();
  try {
    return await desktopStartup.read();
  } catch (error) {
    log.warn("Startup registration unreadable; the stored preference stands for this write", error);
    return stored;
  }
}

async function applySettingsChanges(
  origin: DomainActor,
  changes: SettingChange[],
  policy: SettingsAccessPolicy,
  signal?: AbortSignal,
): Promise<SettingsUpdateResult> {
  const before = readDraft();
  // An old inert preference or a change in OS Settings must not be replayed by
  // a language/start-view patch. Resolve the system field before validation.
  const touchesGeneral = changes.some((change) => change.path.startsWith("general."));
  const storedGeneral = before.general;
  if (touchesGeneral || canAccess(policy, "read", "general.launchAtStartup")) {
    before.general = {
      ...before.general,
      launchAtStartup: await registeredStartup(
        before.general.launchAtStartup,
        changes.some((change) => change.path === "general.launchAtStartup"),
      ),
    };
  }
  if (changes.some((change) => change.path === "general.launchAtStartup") && !desktopStartup.supported()) {
    throw new AppError(ERR_DESKTOP_ONLY, "Startup registration requires desktop");
  }
  if (changes.some((change) => change.path === "general.keepRunningInBackground") && !desktopStartup.supported()) {
    throw new AppError(ERR_DESKTOP_ONLY, "Running in the background requires desktop");
  }
  signal?.throwIfAborted();
  const result = applySettingChangesToDraft(before, changes);
  if (touchesGeneral) before.general = storedGeneral;
  return commitResult(origin, before, result);
}

async function commitResult(
  origin: DomainActor,
  before: SettingsDraft,
  result: { draft: SettingsDraft; changed: SettingChange[] },
  query?: SettingsQuery,
): Promise<SettingsUpdateResult> {
  await commitSettingsDraft(
    before,
    result.draft,
    origin,
    result.changed.some((change) => change.path === "general.launchAtStartup"),
  );
  publishSettingsChanges(origin, result.changed);
  return {
    changed: result.changed,
    settings: { ...settingsSnapshotFromDraft(result.draft, query), revision: settingsObservation.revision },
  };
}

function publishSettingsChanges(origin: DomainActor, changed: SettingChange[]): void {
  if (changed.length > 0) {
    const event: SettingsChangedEvent = stampEventCause(
      {
        type: "settings.changed",
        origin: actorOrigin(origin),
        changes: changed,
      },
      origin,
    );
    for (const listener of [...listeners]) {
      try {
        const result = listener(event);
        if (result && typeof (result as PromiseLike<unknown>).then === "function") {
          void Promise.resolve(result).catch((error) => log.error("Settings event callback failed", error));
        }
      } catch (error) {
        log.error(`settings event handler from "${event.origin}" failed`, error);
      }
    }
  }
}

// Read each patch from the settled predecessor, not from a failed optimistic
// record. Different actors share this order, including after rejected writes.
let updateTail: Promise<unknown> = Promise.resolve();
function enqueueSettingsChanges(
  origin: DomainActor,
  changes: SettingChange[],
  policy: SettingsAccessPolicy,
  signal?: AbortSignal,
): Promise<SettingsUpdateResult> {
  const accepted = structuredClone(changes);
  const pluginIds = accepted.flatMap((change) => /^plugins\.([a-z0-9-]+)\./.exec(change.path)?.[1] ?? []);
  const previous = updateTail;
  const result = withPluginDataWrites(pluginIds, () =>
    previous.then(() =>
      afterSettingsWrites(() => {
        signal?.throwIfAborted();
        return applySettingsChanges(origin, accepted, policy, signal);
      }),
    ),
  );
  // A rejected admission must not sever the ordering of an earlier command.
  updateTail = Promise.allSettled([previous, result]);
  return result;
}

export type SettingsDomain = {
  queries: {
    snapshot(query?: SettingsQuery): Promise<SettingsSnapshot>;
    observe(query: SettingsQuery, handler: (observation: SettingsObservation) => unknown): () => void;
    discover(query?: SettingsQuery): Promise<SettingCatalogEntry[]>;
    options(query: SettingsOptionsQuery, signal?: AbortSignal): Promise<SettingsOptionsPage>;
    read(path: string, target?: SettingsQueryTarget): Promise<SettingReadResult>;
  };
  commands: {
    update(changes: SettingChange[], signal?: AbortSignal): Promise<SettingsUpdateResult>;
    resetReading(request: ReadingSettingsReset, signal?: AbortSignal): Promise<SettingsUpdateResult>;
  };
  events: {
    subscribe(handler: (event: SettingsChangedEvent) => unknown): () => void;
  };
};

export function createSettingsDomain(
  origin: DomainActor,
  access?: SettingsAccessPolicy,
  networkAllowed = !actorOrigin(origin).startsWith("plugin:"),
): SettingsDomain {
  initializeSettingsObservation();
  const policy = actorPolicy(origin, access);
  const settledSnapshot = async (query?: SettingsQuery) => {
    const accepted = query === undefined ? undefined : structuredClone(query);
    await updateTail;
    return afterSettingsWrites(() => visibleSnapshot(policy, accepted));
  };
  return {
    queries: {
      snapshot: settledSnapshot,
      observe: (query, handler) => {
        const accepted = structuredClone(query);
        return settingsObservation.observe(() => settledSnapshot(accepted), handler, origin);
      },
      discover: async (query) => {
        const accepted = query === undefined ? undefined : structuredClone(query);
        await updateTail;
        const snapshot = await afterSettingsWrites(() => settingsSnapshot(accepted));
        return snapshot.settings
          .filter((setting) => canAccess(policy, "discover", setting.path))
          .map(({ value: _value, shortcut: _shortcut, reading: _reading, ...definition }) => ({
            ...definition,
            writable:
              definition.writable &&
              canAccess(policy, "write", definition.path) &&
              (!DESKTOP_ONLY_PATHS.has(definition.path) || desktopStartup.supported()),
          }));
      },
      options: async (query, signal) => {
        signal?.throwIfAborted();
        const accepted = validateSettingsOptionsQuery(structuredClone(query));
        if (!canAccess(policy, "discover", accepted.path)) {
          throw new AppError("settings/options-forbidden", "Setting option discovery is not granted");
        }
        const system = isFontSetting(accepted.path) ? systemFontOptions(await listSystemFonts()) : [];
        // Imported font files are catalog-like options too (the registry is
        // device-shared, not per-setting); they ride the same dynamic seam.
        const imported = isFontSetting(accepted.path) ? userFontOptions(await listUserFonts()) : [];
        await updateTail;
        const snapshot = await afterSettingsWrites(() => settingsSnapshot({ target: accepted.target }));
        signal?.throwIfAborted();
        const setting = snapshot.settings.find((entry) => entry.path === accepted.path);
        if (!setting) throw new AppError("settings/options-invalid", "Setting is unavailable for this target");
        if (setting.dynamicOptions)
          return dynamicOptions.query(accepted, pluginOptionSource(accepted.path, networkAllowed), signal);
        return dynamicOptions.staticPage(
          [...(setting.options ?? []), ...imported, ...system],
          snapshot.revision,
          accepted,
        );
      },
      read: async (path, target) => {
        const normalizedPath = String(path);
        if (!canAccess(policy, "read", normalizedPath)) {
          throw new AppError("settings/forbidden", `settings read is not permitted: ${normalizedPath}`);
        }
        const resolvedTarget = target ?? { kind: "global" as const };
        await updateTail;
        const descriptor = (
          await afterSettingsWrites(() => visibleSnapshot({ read: [normalizedPath] }, { target: resolvedTarget }))
        ).settings.find((setting) => setting.path === normalizedPath);
        if (!descriptor) throw new Error(`unknown setting: ${normalizedPath}`);
        return {
          path: descriptor.path,
          value: descriptor.value as SettingValue,
          target: resolvedTarget,
          ...(descriptor.reading ? { reading: descriptor.reading } : {}),
        };
      },
    },
    commands: {
      resetReading: async (request, signal) => {
        const accepted = structuredClone(request);
        const result = updateTail.then(() =>
          afterSettingsWrites(async () => {
            signal?.throwIfAborted();
            const before = readDraft();
            if (readingResetPaths(before).some((path) => !canAccess(policy, "write", path))) {
              throw new AppError("memory/forbidden", "Reset requires write access to every reader preference");
            }
            const result = resetReadingDraft(before, accepted);
            return commitResult(origin, before, result, {
              section: "reading",
              target:
                accepted.target.kind === "book"
                  ? { kind: "book", bookId: accepted.target.bookId.trim() }
                  : { kind: "global" },
            });
          }),
        );
        updateTail = settled(result);
        const committed = await result;
        return { ...committed, settings: filterSnapshot(policy, committed.settings) };
      },
      update: async (changes, signal) => {
        signal?.throwIfAborted();
        for (const change of changes) {
          if (!canAccess(policy, "write", change.path)) {
            throw new AppError("settings/forbidden", `settings write is not permitted: ${change.path}`);
          }
        }
        const result = await enqueueSettingsChanges(origin, changes, policy, signal);
        return { ...result, settings: filterSnapshot(policy, result.settings) };
      },
    },
    events: {
      subscribe: (handler) => {
        const filtered = (event: SettingsChangedEvent) => {
          const changes = event.changes.filter((change) => canAccess(policy, "read", change.path));
          if (changes.length > 0) return handler(copyEventCause(event, { ...event, changes }));
        };
        listeners.add(filtered);
        return () => listeners.delete(filtered);
      },
    },
  };
}
