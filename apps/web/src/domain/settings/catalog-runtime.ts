import type {
  SettingChange,
  SettingDescriptor,
  SettingOption,
  SettingsOverrideSummary,
  SettingsQuery,
  SettingsSection,
  SettingsSnapshot,
  SettingsTarget,
} from "@read-aware/core";
import { buildSettingDefinitions, validateSettingValue, type SettingDefinition, type SettingsDraft } from "./catalog";

export type { SettingsDraft } from "./catalog";
import { shortcutMetadata } from "./shortcut-preferences";
import { assertShortcutChanges } from "@/features/settings/lib/shortcut-catalog";
import { DEFAULT_READER_PREFERENCES } from "@/features/settings/lib/reader-settings";

function definitionOptions(definition: SettingDefinition, draft: SettingsDraft): SettingOption[] | undefined {
  if (!definition.options) return undefined;
  return typeof definition.options === "function" ? definition.options(draft) : definition.options;
}

function activeOverrides(draft: SettingsDraft, section?: SettingsSection): SettingsOverrideSummary[] {
  if (section && section !== "reading") return [];
  // Only book-targetable paths can be shadowed; device-local reading paths
  // (page-turn input) are never part of a book override.
  const paths = buildSettingDefinitions(draft)
    .filter((definition) => definition.section === "reading" && definition.supportedTargets?.includes("book"))
    .map((definition) => definition.path);
  return Object.entries(draft.readerOverrides)
    .filter(([, override]) => override.scope === "book")
    .map(([bookId]) => ({ target: { kind: "book" as const, bookId }, paths }));
}

export function settingsSnapshotFromDraft(draft: SettingsDraft, query: SettingsQuery = {}): SettingsSnapshot {
  const target = query.target ?? { kind: "global" as const };
  if (target.kind === "book" && query.section && query.section !== "reading") {
    throw new Error("book targets are available only for reading settings");
  }
  const settings = buildSettingDefinitions(draft)
    .filter((definition) => !query.section || definition.section === query.section)
    .filter((definition) => target.kind === "global" || definition.supportedTargets?.includes("book"))
    .map<SettingDescriptor>((definition) => {
      const options = definitionOptions(definition, draft);
      const override = target.kind === "book" ? draft.readerOverrides[target.bookId] : undefined;
      return {
        path: definition.path,
        section: definition.section,
        label: definition.label,
        ...(definition.description ? { description: definition.description } : {}),
        kind: definition.kind,
        ...(definition.dynamicOptions ? { dynamicOptions: true } : {}),
        value: definition.read(draft, target),
        writable: Boolean(definition.write),
        ...(definition.section === "reading" && definition.supportedTargets?.includes("book")
          ? {
              reading: {
                source: override?.scope === "book" ? ("book" as const) : ("global" as const),
                override: override
                  ? override.scope === "book"
                    ? ("active" as const)
                    : ("inactive" as const)
                  : ("absent" as const),
                defaultValue: definition.read(
                  { ...draft, reading: { ...DEFAULT_READER_PREFERENCES } },
                  { kind: "global" },
                ),
              },
            }
          : {}),
        ...(definition.kind === "key-chord" ? { shortcut: shortcutMetadata(draft, definition.path) } : {}),
        ...(definition.nullable ? { nullable: true } : {}),
        ...(options ? { options } : {}),
        ...(definition.write && definition.supportedTargets ? { supportedTargets: definition.supportedTargets } : {}),
      };
    });
  return { revision: 0, target, settings, overrides: activeOverrides(draft, query.section) };
}

function cloneDraft(draft: SettingsDraft): SettingsDraft {
  return {
    general: { ...draft.general },
    shelf: { ...draft.shelf },
    shortcuts: { ...draft.shortcuts, bindings: { ...draft.shortcuts.bindings } },
    appearance: { ...draft.appearance },
    reading: { ...draft.reading },
    pageTurn: { ...draft.pageTurn },
    selection: { ...draft.selection },
    headerFooter: {
      ...draft.headerFooter,
      slots: Object.fromEntries(
        Object.entries(draft.headerFooter.slots).map(([k, v]) => [k, [...v]]),
      ) as typeof draft.headerFooter.slots,
    },
    bookLanguages: draft.bookLanguages,
    contentTypography: { ...draft.contentTypography },
    defaultMarkColor: draft.defaultMarkColor,
    updateChannel: draft.updateChannel,
    readerOverrides: Object.fromEntries(
      Object.entries(draft.readerOverrides).map(([bookId, override]) => [
        bookId,
        { ...override, settings: { ...override.settings } },
      ]),
    ),
    aiPreferences: { ...draft.aiPreferences },
    aiConfig: draft.aiConfig ? { ...draft.aiConfig } : null,
    pluginThemes: draft.pluginThemes,
    pluginFonts: draft.pluginFonts,
    readerStatus: draft.readerStatus,
    shelfFacets: draft.shelfFacets,
    shelfLayouts: draft.shelfLayouts,
    menus: {
      config: Object.fromEntries(
        Object.entries(draft.menus.config).map(([surface, layout]) => [
          surface,
          { visible: [...layout.visible], overflow: [...layout.overflow] },
        ]),
      ) as SettingsDraft["menus"]["config"],
      sources: draft.menus.sources,
    },
    pluginSettings: {
      declared: draft.pluginSettings.declared,
      values: Object.fromEntries(
        Object.entries(draft.pluginSettings.values).map(([id, values]) => [id, { ...values }]),
      ),
    },
  };
}

function mutableFingerprint(draft: SettingsDraft): string {
  const aiConfig = draft.aiConfig ? { ...draft.aiConfig, apiKey: draft.aiConfig.apiKey ? "configured" : "" } : null;
  return JSON.stringify({
    general: draft.general,
    shelf: draft.shelf,
    shortcuts: draft.shortcuts.bindings,
    appearance: draft.appearance,
    reading: draft.reading,
    pageTurn: draft.pageTurn,
    selection: draft.selection,
    headerFooter: draft.headerFooter,
    contentTypography: draft.contentTypography,
    defaultMarkColor: draft.defaultMarkColor,
    updateChannel: draft.updateChannel,
    readerOverrides: draft.readerOverrides,
    aiPreferences: draft.aiPreferences,
    aiConfig,
    menuConfig: draft.menus.config,
    pluginSettings: draft.pluginSettings.values,
  });
}

function targetKey(target: SettingsTarget): string {
  return target.kind === "book" ? `book:${target.bookId}` : target.kind;
}

export function applySettingChangesToDraft(
  source: SettingsDraft,
  changes: SettingChange[],
): { draft: SettingsDraft; changed: SettingChange[] } {
  if (changes.length === 0) {
    throw new Error("at least one settings change is required");
  }
  const draft = cloneDraft(source);
  const definitions = new Map(buildSettingDefinitions(draft).map((entry) => [entry.path, entry]));
  const seen = new Set<string>();
  const changed: SettingChange[] = [];

  for (const change of changes) {
    const definition = definitions.get(change.path);
    if (!definition?.write || !definition.supportedTargets) {
      throw new Error(`unknown or read-only setting: ${change.path}`);
    }
    if (!change.target && definition.supportedTargets.length > 1) {
      throw new Error(`${change.path} requires an explicit target: ${definition.supportedTargets.join(", ")}`);
    }
    const requestedTarget = change.target ?? { kind: "global" as const };
    const target: SettingsTarget =
      requestedTarget.kind === "book" ? { kind: "book", bookId: requestedTarget.bookId.trim() } : requestedTarget;
    if (!definition.supportedTargets.includes(target.kind)) {
      throw new Error(`${change.path} does not support target ${target.kind}`);
    }
    if (target.kind === "book" && !target.bookId) {
      throw new Error("book target requires bookId");
    }
    const dedupeKey = `${change.path}@${targetKey(target)}`;
    if (seen.has(dedupeKey)) {
      throw new Error(`duplicate settings change: ${dedupeKey}`);
    }
    seen.add(dedupeKey);

    const value = validateSettingValue(definition, change.value, draft);
    const before = mutableFingerprint(draft);
    definition.write(draft, value, target);
    if (mutableFingerprint(draft) !== before) {
      changed.push({ path: change.path, value, target });
    }
  }

  assertShortcutChanges(source.shortcuts.bindings, draft.shortcuts.bindings, draft.shortcuts);
  return { draft, changed };
}
