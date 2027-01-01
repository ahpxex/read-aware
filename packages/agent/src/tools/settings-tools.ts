import type { AgentTool } from "@earendil-works/pi-agent-core";
import { AppError, type ReadingSettingsReset, type SettingsOptionsQuery } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import type {
  AgentSettingChange,
  AgentSettingsQueryTarget,
  AgentSettingsQuery,
  AgentSettingsSnapshot,
  AgentSettingsTarget,
  AgentSettingsUpdateResult,
} from "../settings";
import type { ThreadScope } from "../thread-scope";
import { requireShelfBooks } from "./current-book";
import { pageOf } from "./paging";
import { textResult } from "./tool-result";
import { arr, bool, int, lit, nul, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";

const sectionSchema = union([
  lit("general", {
    description:
      "General application behavior, including whether this device rings reminders and whether closing the window keeps the desktop app running in the background",
  }),
  lit("appearance", {
    description: "Application appearance and chat/note content typography, not reader pages",
  }),
  lit("reading", {
    description:
      "Reader pages: theme, font, and reading mode; plus device-local page-turn input (tap zones, volume keys), which is global-only",
  }),
  lit("annotations", { description: "Preferences for new highlights and underlines" }),
  lit("shelf", {
    description: "Device-local shelf layout, grouping and sort order, not book data or selection",
  }),
  lit("shortcuts", {
    description: "Current keyboard bindings, registered defaults, overrides and conflicting paths",
  }),
  lit("ai", { description: "Non-sensitive AI behavior preferences" }),
  lit("menus", {
    description:
      "User-arranged menu surfaces (primary navigation, header bars, selection menu): ordered visible/overflow item lists",
  }),
  lit("plugins", {
    description: "Settings declared by enabled plugins, path form plugins.<pluginId>.<field>",
  }),
]);

const globalTargetSchema = obj({ kind: lit("global") });

function bookTargetSchema(scope: ThreadScope) {
  return obj({
    kind: lit("book"),
    bookId:
      scope.kind === "book"
        ? opt(
            str({
              minLength: 1,
              description: "Defaults to the current book in an in-book agent",
            }),
          )
        : str({ minLength: 1 }),
  });
}

function queryTargetSchema(scope: ThreadScope) {
  return union([globalTargetSchema, bookTargetSchema(scope)]);
}

function writeTargetSchema(scope: ThreadScope) {
  return union([globalTargetSchema, bookTargetSchema(scope), obj({ kind: lit("all-books") })]);
}

const settingValueSchema = union([nul(), bool(), num(), str(), arr(str({ minLength: 1 }), { maxItems: 64 })]);

function settingChangeSchema(scope: ThreadScope) {
  return obj({
    path: str({
      minLength: 3,
      description: "An exact writable path returned by get_settings.",
    }),
    value: settingValueSchema,
    target: opt(writeTargetSchema(scope)),
  });
}

async function normalizeTarget(
  deps: RuntimeDeps,
  scope: ThreadScope,
  target: { kind: string; bookId?: string } | undefined,
): Promise<AgentSettingsTarget | undefined> {
  if (!target) return undefined;
  if (target.kind !== "book") return target as AgentSettingsTarget;
  const bookId = target.bookId?.trim() || (scope.kind === "book" ? String(scope.bookId) : "");
  if (!bookId) throw new Error("book target requires bookId");
  await requireShelfBooks(scope, deps, bookId);
  return { kind: "book", bookId };
}

function shadowWarnings(result: AgentSettingsUpdateResult) {
  return result.changed.flatMap((change) => {
    if (change.target?.kind !== "global") return [];
    const bookIds = result.settings.overrides
      .filter((override) => override.paths.includes(change.path))
      .map((override) => override.target.bookId);
    return bookIds.length > 0
      ? [
          {
            path: change.path,
            message: "The global value changed, but book overrides still take precedence.",
            shadowedBy: bookIds.map((bookId) => ({ kind: "book", bookId })),
          },
        ]
      : [];
  });
}

/** Overrides a large library can have hundreds of; the count says when some are left out. */
const OVERRIDE_CHARS = 6_000;
function overridesIn({ overrides }: AgentSettingsSnapshot) {
  const { page, total } = pageOf(overrides, { chars: OVERRIDE_CHARS });
  return { overrides: page, ...(page.length < total ? { overridesTotal: total } : {}) };
}

/**
 * The catalog by section, each setting as its path, name and value. Whole, with
 * every option and explanation, it is longer than an answer may be.
 */
function settingsIndex(snapshot: AgentSettingsSnapshot) {
  const sections: Record<string, { path: string; label: string; value: unknown }[]> = {};
  for (const { section, path, label, value } of snapshot.settings)
    (sections[section] ??= []).push({ path, label, value });
  return {
    revision: snapshot.revision,
    target: snapshot.target,
    sections,
    ...overridesIn(snapshot),
    note: "Pass section for the valid options, kinds and targets of its settings, which a change needs.",
  };
}

/** The changed settings as they now stand: what a receipt is for. The rest of the catalog did not change. */
function changedSettings({ changed, settings }: AgentSettingsUpdateResult) {
  const paths = new Set(changed.map((change) => change.path));
  return settings.settings
    .filter((setting) => paths.has(setting.path))
    .map(({ path, label, value, reading, shortcut }) => ({
      path,
      label,
      value,
      ...(reading ? { reading } : {}),
      ...(shortcut ? { shortcut } : {}),
    }));
}

export function buildSettingsTools(scope: ThreadScope, deps: RuntimeDeps): AgentTool[] {
  const getSettingOptions: AgentTool = {
    name: "get_setting_options",
    label: "Find setting options",
    description:
      "Search and page through one exact setting's available options without reading its current value. For dynamicOptions plugin fields, invokes the owning plugin's registered catalog (such as TTS voices) using saved settings/credentials; may contact its configured provider, but never synthesizes audio or returns credentials/settings. The list is a 60-second snapshot; empty means the provider offered no suggestions, not that manual values are forbidden. reading.fontFamily and appearance.contentTypography.fontFamily include installed system fonts as well as curated and enabled plugin fonts. Copy the returned value into update_settings; do not invent family names. This lists names, not font files or render readiness, and does not download fonts. Retain the same path/search/target and revision for later pages; restart at offset zero if stale. Installing system fonts requires restarting the app to refresh its session cache.",
    parameters: obj({
      path: str({ minLength: 1, maxLength: 256 }),
      search: opt(str({ maxLength: 120 })),
      offset: opt(int({ minimum: 0 })),
      limit: opt(int({ minimum: 1, maximum: 50 })),
      revision: opt(int({ minimum: 0 })),
      target: opt(queryTargetSchema(scope)),
    }),
    execute: async (_id, params, signal) => {
      const query = structuredClone(params) as SettingsOptionsQuery;
      signal?.throwIfAborted();
      if (query.limit !== undefined && (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 50)) {
        throw new AppError("settings/options-invalid", "Choose at most 50 options per page");
      }
      const target = (await normalizeTarget(deps, scope, query.target)) as AgentSettingsQueryTarget | undefined;
      const result = await deps.settings.getSettingOptions({ ...query, target, limit: query.limit ?? 20 }, signal);
      signal?.throwIfAborted();
      return textResult(result);
    },
  };
  const getSettings: AgentTool = {
    name: "get_settings",
    label: "Read settings",
    description:
      "Read current non-sensitive settings. Without section: every setting's path, name and value, to find one. With section, before changing anything in it: each entry has its exact path, current value, value kind, valid options, writability, and supportedTargets. Installed system fonts and larger option lists are in get_setting_options. Reader page theme/font/mode live in section=reading; section=appearance is application appearance and chat/note content typography. section=annotations includes the default color for new marks, not edits to existing annotations. target=book inspects one book, in a book agent the current one by default. overrides lists scoped values that shadow global defaults. API keys and Custom endpoint values are never exposed.",
    parameters: obj({
      section: opt(sectionSchema),
      target: opt(queryTargetSchema(scope)),
    }),
    execute: async (_id, params) => {
      const raw = params as Omit<AgentSettingsQuery, "target"> & {
        target?: { kind: string; bookId?: string };
      };
      const target = (await normalizeTarget(deps, scope, raw.target)) as AgentSettingsQueryTarget | undefined;
      const query: AgentSettingsQuery = { section: raw.section, target };
      const snapshot = await deps.settings.getSettings(query);
      return textResult({
        settings: raw.section ? { ...snapshot, ...overridesIn(snapshot) } : settingsIndex(snapshot),
      });
    },
  };

  const updateSettings: AgentTool = {
    name: "update_settings",
    label: "Update settings",
    description:
      "Update ordinary settings only when the user explicitly asks. Always call get_settings with its section first, then copy exact writable paths and values/options from its catalog. Never invent paths. For kind=id-list (menus), write the COMPLETE ordered array using available options. For kind=key-chord (shortcuts), write optional mod/alt/shift tokens followed by one KeyboardEvent.key, e.g. [mod,shift,k]; null restores the registered default, not unbind. Read shortcut metadata for defaults, overrides, availability and conflicts; swap conflicting bindings in ONE batch. A setting with multiple supportedTargets requires an explicit target; call ask_user when scope is ambiguous. Global-only settings may omit target. Global changes may be shadowed by book overrides. This tool cannot access API keys, Custom endpoint destinations, destructive data actions or plugin lifecycle.",
    parameters: obj({
      changes: arr(settingChangeSchema(scope), { minItems: 1, maxItems: 50 }),
    }),
    executionMode: "sequential",
    execute: async (_id, params) => {
      const { changes: rawChanges } = params as {
        changes: Array<
          Omit<AgentSettingChange, "target"> & {
            target?: { kind: string; bookId?: string };
          }
        >;
      };
      if (!Array.isArray(rawChanges) || rawChanges.length === 0) {
        throw new Error("at least one settings change is required");
      }
      const changes: AgentSettingChange[] = await Promise.all(
        rawChanges.map(async (change) => ({
          path: change.path,
          value: change.value,
          target: await normalizeTarget(deps, scope, change.target),
        })),
      );
      const result = await deps.settings.updateSettings(changes);
      const warnings = shadowWarnings(result);
      return textResult({
        updated: result.changed.length > 0,
        changed: result.changed,
        settings: changedSettings(result),
        ...(warnings.length > 0 ? { warnings } : {}),
      });
    },
  };

  const resetReading: AgentTool = {
    name: "reset_reading_settings",
    label: "Reset reading appearance",
    executionMode: "sequential",
    description:
      "Only on explicit user request, reset the WHOLE reader-preference bundle after reading get_settings. target is required; ask_user if scope is ambiguous. action=defaults with global restores built-in global preferences but retains book overrides; with book stores built-in defaults as that book's active override; with all-books resets global and deletes all active/remembered overrides. action=inherit with book deletes its override and follows future global changes; with all-books deletes every override without changing global values. inherit is invalid for global. Equal values are not the same as removing an override. get_settings reading metadata exposes source, active/inactive/absent override and built-in defaultValue. This does not reset general/AI/plugin preferences, positions or book data. Cancellation before persistence prevents the reset; dispatched writes are not rolled back by later cancellation.",
    parameters: obj({ action: oneOf(["defaults", "inherit"]), target: writeTargetSchema(scope) }),
    execute: async (_id, params, signal) => {
      const accepted = structuredClone(params) as {
        action: "defaults" | "inherit";
        target?: { kind: string; bookId?: string };
      };
      signal?.throwIfAborted();
      const target = await normalizeTarget(deps, scope, accepted.target);
      if (
        !target ||
        !["defaults", "inherit"].includes(accepted.action) ||
        (accepted.action === "inherit" && target.kind === "global")
      ) {
        throw new AppError("ui/invalid-target", "Choose an explicit valid reading reset scope");
      }
      signal?.throwIfAborted();
      const result = await deps.settings.resetReading(
        { action: accepted.action, target } as ReadingSettingsReset,
        signal,
      );
      return textResult({
        changed: result.changed,
        settings: changedSettings(result),
        ...overridesIn(result.settings),
      });
    },
  };
  return [getSettings, getSettingOptions, updateSettings, resetReading];
}
