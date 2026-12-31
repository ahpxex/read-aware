import type {
  SettingDescriptor,
  SettingOption,
  SettingValue,
  SettingsQueryTarget,
  SettingsSection,
  SettingsTarget,
} from "@read-aware/core";
import type { CustomOpenAIApi, ThinkingLevel } from "@read-aware/agent";
import { LOCALES, LOCALE_LABELS } from "@/i18n/config";
import { detectInitialLocale } from "@/i18n/detect";
import {
  dateSettingViolation,
  multiChoiceSettingValue,
  numberSettingViolation,
  textLengthViolation,
} from "./plugin-setting-range";
import type { AppSettings, AppThemePreference } from "@/features/settings/lib/app-settings";
import type { AIPreferences } from "@/features/settings/lib/ai-preferences";
import type { GeneralSettings } from "@/features/settings/lib/general-settings";
import type { ReaderOverrides } from "@/features/settings/lib/reader-overrides";
import type { ReaderBookLanguages } from "@/features/settings/lib/reader-languages";
import {
  currentPageContext,
  customTypographyFromPresets,
  READER_CUSTOM_TYPOGRAPHY_LIMITS,
  readerPreferencesForLanguage,
  snapCustomTypographyValue,
} from "@/features/settings/lib/reader-settings";
import type {
  ReaderFontFamily,
  ReaderSettingsPreferences,
  ReaderThemePreference,
} from "@/features/settings/lib/reader-settings";
import { applyReaderThemeSelection } from "@/features/settings/lib/reader-theme";
import { builtinThemesFor } from "@/features/settings/lib/appearance-control";
import { contributionText } from "@/i18n/plugin-text";
import { isTimeOfDay } from "@read-aware/core";
import { toPluginRef } from "@/features/plugins/lib/plugin-theme";
import type {
  RegisteredPluginFont,
  RegisteredPluginTheme,
  RegisteredReaderStatusItem,
  RegisteredShelfFacet,
} from "@/features/plugins/lib/plugin-types";
import { DEFAULT_THINKING_LEVEL, THINKING_LEVELS, type AIConfig } from "@/features/ai/lib/ai-config";
import {
  knownSurfaceItems,
  menuCatalog,
  resolvedSurfaceLayout,
  type MenuSources,
} from "@/features/menus/lib/menu-catalog";
import {
  arrangeSurface,
  SURFACE_RULES,
  type MenuArrangementError,
  type MenuConfig,
  type MenuSurface,
} from "@/features/menus/state/menu-config";
import type { AgentPluginSettings } from "@/features/plugins/lib/plugin-settings";
import type { ContentTypographySettings } from "@/features/settings/lib/content-typography";
import type { UpdateChannel } from "@/platform/update-channel";
import type { Highlight } from "@/features/annotations/lib/annotation-types";
import { contentPreferenceDefinitions } from "./content-preferences";
import { GROUPS, type ShelfView } from "@/features/shelf/lib/shelf-view";
import { shelfPreferenceDefinitions } from "./shelf-preferences";
import {
  PAGE_TURN_TAP_ZONE_WIDTHS,
  type PageTurnSettings,
  type PageTurnTapZoneWidth,
  type PageTurnTapZones,
  type VolumeKeyDirection,
} from "./page-turn-settings";
import {
  HEADER_FOOTER_ITEMS,
  HEADER_FOOTER_POSITIONS,
  type HeaderFooterCoreItem,
  type HeaderFooterItem,
  type HeaderFooterPosition,
  type HeaderFooterSettings,
} from "./header-footer-settings";
import type { SelectionSettings } from "./selection-settings";
import { shortcutPreferenceDefinitions } from "./shortcut-preferences";
import type { ShortcutEnvironment } from "@/features/settings/lib/shortcut-catalog";
import type { ShortcutBindings } from "@/features/settings/lib/shortcuts";
import { cleanFontFamily, fontOptions } from "./font-options";
import type { PluginFormField, PluginFormValues } from "@/features/plugins/lib/plugin-types";

export type SettingsDraft = {
  general: GeneralSettings;
  shelf: ShelfView;
  shortcuts: ShortcutEnvironment & { bindings: ShortcutBindings };
  appearance: AppSettings;
  reading: ReaderSettingsPreferences;
  readerOverrides: ReaderOverrides;
  /** Device-local tap-zone and volume-key page turning (global-only). */
  pageTurn: PageTurnSettings;
  /** Device-local reader header/footer strips (global-only). */
  headerFooter: HeaderFooterSettings;
  /** Device-local smart selection (global-only). */
  selection: SelectionSettings;
  /** Derived source-language hints, not writable settings. */
  bookLanguages?: ReaderBookLanguages;
  contentTypography: ContentTypographySettings;
  defaultMarkColor: Highlight["color"];
  updateChannel: UpdateChannel;
  aiPreferences: AIPreferences;
  aiConfig: AIConfig | null;
  pluginThemes: RegisteredPluginTheme[];
  pluginFonts: RegisteredPluginFont[];
  /** Environment: what plugins have for the header and footer strips. */
  readerStatus: RegisteredReaderStatusItem[];
  /** Environment: the groupings plugins offer for the shelf. */
  shelfFacets: RegisteredShelfFacet[];
  menus: {
    /** Mutable: the user-arranged layouts (menuConfigAtom). */
    config: MenuConfig;
    /** Environment: plugin contributions and the host's text services that
     *  define the known items. */
    sources: MenuSources;
  };
  pluginSettings: {
    /** Environment: agent-visible declared fields of enabled plugins. */
    declared: AgentPluginSettings[];
    /** Mutable: stored value objects, keyed by plugin id. */
    values: Record<string, PluginFormValues>;
  };
};

export type SettingDefinition = {
  path: string;
  section: SettingsSection;
  label: string;
  description?: string;
  kind: SettingDescriptor["kind"];
  nullable?: boolean;
  dynamicOptions?: boolean;
  options?: SettingOption[] | ((draft: SettingsDraft) => SettingOption[]);
  supportedTargets?: SettingsTarget["kind"][];
  read: (draft: SettingsDraft, target: SettingsQueryTarget) => SettingValue;
  write?: (draft: SettingsDraft, value: SettingValue, target: SettingsTarget) => void;
  validate?: (value: SettingValue, draft: SettingsDraft) => SettingValue;
};

const GLOBAL_TARGETS: SettingsTarget["kind"][] = ["global"];
const READING_TARGETS: SettingsTarget["kind"][] = ["global", "all-books", "book"];

function option(value: SettingValue, label = String(value)): SettingOption {
  return { value, label };
}

function enumOptions(values: readonly string[]): SettingOption[] {
  return values.map((value) => option(value));
}

/**
 * The agent names theme values in English regardless of the UI language —
 * its settings snapshot is model-facing, not user-facing. The VALUES come
 * from the shared appearance vocabulary (`appearance-control`), so UI, Agent,
 * and path-scoped plugin access can never offer different sets.
 */
const BUILTIN_THEME_LABELS: Record<string, string> = {
  system: "System",
  auto: "Automatic",
  light: "Light",
  warm: "Cream",
  sepia: "Sepia",
  dark: "Dark",
};

function themeOptions(draft: SettingsDraft, surface: "app" | "reader"): SettingOption[] {
  return [
    ...builtinThemesFor(surface).map((builtin) => ({
      value: builtin.value,
      label: BUILTIN_THEME_LABELS[builtin.value] ?? builtin.value,
      source: "builtin" as const,
      ...(builtin.polarity ? { polarity: builtin.polarity } : {}),
    })),
    ...draft.pluginThemes
      .filter((theme) => (surface === "app" ? theme.app : theme.reader))
      .map((theme) => ({
        value: toPluginRef(theme.pluginId, theme.id),
        label: contributionText(theme.name),
        source: "plugin" as const,
        pluginName: contributionText(theme.pluginName),
        polarity: theme.polarity,
      })),
  ];
}

function appThemeOptions(draft: SettingsDraft): SettingOption[] {
  return themeOptions(draft, "app");
}

function readerThemeOptions(draft: SettingsDraft): SettingOption[] {
  return themeOptions(draft, "reader");
}

function enumValue(definition: SettingDefinition, value: SettingValue, draft: SettingsDraft): SettingValue {
  const options = typeof definition.options === "function" ? definition.options(draft) : (definition.options ?? []);
  if (!options.some((candidate) => Object.is(candidate.value, value))) {
    throw new Error(
      `${definition.path} must be one of: ${options.map((candidate) => String(candidate.value)).join(", ")}`,
    );
  }
  return value;
}

export function validateSettingValue(
  definition: SettingDefinition,
  value: SettingValue,
  draft: SettingsDraft,
): SettingValue {
  if (value === null) {
    if (definition.nullable) return value;
    throw new Error(`${definition.path} cannot be null`);
  }
  if (definition.validate) return definition.validate(value, draft);
  if (definition.kind === "enum") return enumValue(definition, value, draft);
  if (definition.kind === "boolean" && typeof value !== "boolean") {
    throw new Error(`${definition.path} must be a boolean`);
  }
  if (definition.kind === "string" && typeof value !== "string") {
    throw new Error(`${definition.path} must be a string`);
  }
  if (definition.kind === "integer" && (typeof value !== "number" || !Number.isInteger(value))) {
    throw new Error(`${definition.path} must be an integer`);
  }
  if (definition.kind === "number" && (typeof value !== "number" || !Number.isFinite(value))) {
    throw new Error(`${definition.path} must be a number`);
  }
  return value;
}

function cleanModel(value: SettingValue, path: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${path} must be a non-empty string`);
  }
  return value.trim();
}

function readingPrefs(draft: SettingsDraft, target: SettingsQueryTarget): ReaderSettingsPreferences {
  if (target.kind !== "book") return draft.reading;
  const override = draft.readerOverrides[target.bookId];
  return override?.scope === "book"
    ? override.settings
    : readerPreferencesForLanguage(draft.reading, draft.bookLanguages?.[target.bookId]);
}

function writeReading(
  draft: SettingsDraft,
  target: SettingsTarget,
  /** `language` is the book's, where one is meant. */
  update: (current: ReaderSettingsPreferences, language?: string) => ReaderSettingsPreferences,
): void {
  if (target.kind === "global") {
    draft.reading = update(draft.reading);
    return;
  }
  if (target.kind === "all-books") {
    draft.reading = update(draft.reading);
    if (draft.reading.languageFonts) {
      draft.reading.languageFonts = Object.fromEntries(
        Object.entries(draft.reading.languageFonts).map(([language, font]) => {
          const next = update({ ...draft.reading, ...font });
          return [language, { fontFamily: next.fontFamily, fontWeight: next.fontWeight }];
        }),
      );
    }
    for (const [bookId, override] of Object.entries(draft.readerOverrides)) {
      draft.readerOverrides[bookId] = {
        ...override,
        settings: update(override.settings, draft.bookLanguages?.[bookId]),
      };
    }
    return;
  }
  const bookId = target.bookId.trim();
  if (!bookId) throw new Error("book target requires bookId");
  const existing = draft.readerOverrides[bookId];
  const base =
    existing?.scope === "book"
      ? existing.settings
      : readerPreferencesForLanguage(draft.reading, draft.bookLanguages?.[bookId]);
  draft.readerOverrides[bookId] = { scope: "book", settings: update(base, draft.bookLanguages?.[bookId]) };
}

function assertThinkingLevel(value: SettingValue): ThinkingLevel {
  const levels = THINKING_LEVELS;
  if (typeof value !== "string" || !levels.includes(value as ThinkingLevel)) {
    throw new Error(`unsupported thinking level: ${String(value)}`);
  }
  return value as ThinkingLevel;
}

type AIConnectionPatch = Partial<{
  primaryModel: string;
  fastModel: string | null;
  thinkingLevel: ThinkingLevel;
  fastThinkingLevel: ThinkingLevel;
  customApi: CustomOpenAIApi;
  customSupportsThinking: boolean;
  customMaxOutputTokens: number | null;
}>;

function nextAIConfig(config: AIConfig | null, patch: AIConnectionPatch): AIConfig {
  if (!config) throw new Error("AI connection settings have not been configured yet");

  const primaryModel = patch.primaryModel ?? config.model;
  const hadSeparateFastModel = Boolean(config.fastModel && config.fastModel !== config.model);
  let fastModel: string | undefined;
  if (patch.fastModel === null) {
    fastModel = undefined;
  } else if (patch.fastModel !== undefined) {
    fastModel = patch.fastModel === primaryModel ? undefined : patch.fastModel;
  } else {
    fastModel = hadSeparateFastModel ? config.fastModel : undefined;
    if (fastModel === primaryModel) fastModel = undefined;
  }

  if (patch.fastThinkingLevel !== undefined && !fastModel) {
    throw new Error("ai.connection.fastThinkingLevel requires a separate Fast model");
  }
  const customPatchRequested =
    patch.customApi !== undefined ||
    patch.customSupportsThinking !== undefined ||
    patch.customMaxOutputTokens !== undefined;
  if (customPatchRequested && config.provider !== "custom") {
    throw new Error("Custom compatibility settings require the active Custom provider");
  }

  const thinkingLevel = patch.thinkingLevel ?? config.thinkingLevel ?? DEFAULT_THINKING_LEVEL;
  return {
    ...config,
    model: primaryModel,
    fastModel,
    thinkingLevel,
    fastThinkingLevel: fastModel
      ? (patch.fastThinkingLevel ?? config.fastThinkingLevel ?? thinkingLevel)
      : thinkingLevel,
    ...(config.provider === "custom"
      ? {
          customApi: patch.customApi ?? config.customApi,
          customSupportsThinking: patch.customSupportsThinking ?? config.customSupportsThinking,
          customMaxOutputTokens:
            patch.customMaxOutputTokens === null
              ? undefined
              : (patch.customMaxOutputTokens ?? config.customMaxOutputTokens),
        }
      : {}),
  };
}

function globalDefinition(definition: Omit<SettingDefinition, "supportedTargets">): SettingDefinition {
  return {
    ...definition,
    supportedTargets: definition.write ? GLOBAL_TARGETS : undefined,
  };
}

function readingDefinition(definition: Omit<SettingDefinition, "section" | "supportedTargets">): SettingDefinition {
  return {
    ...definition,
    section: "reading",
    supportedTargets: READING_TARGETS,
  };
}

const PAGE_TURN_DEVICE_LOCAL = "Device-local page-turn input; applies to every book and is never overridden per book.";

/** Tap zones and volume keys. Paths sit with the reader settings but are
 *  global-only: input habits belong to the device, not to one book. */
function pageTurnDefinitions(): SettingDefinition[] {
  return [
    {
      path: "reading.pageTurn.tapZones",
      section: "reading",
      label: "Tap to turn pages",
      description: `${PAGE_TURN_DEVICE_LOCAL} off: every tap toggles the reader toolbar. sides: the left zone turns back and the right zone forward (mirrored in right-to-left books). forward: both side zones turn forward, for one-handed reading. The center band always toggles the toolbar; in scroll mode a turn scrolls one screen.`,
      kind: "enum",
      supportedTargets: ["global"],
      options: [
        { value: "off", label: "Off" },
        { value: "sides", label: "Left back, right forward" },
        { value: "forward", label: "Both sides forward" },
      ] satisfies { value: PageTurnTapZones; label: string }[],
      read: (state) => state.pageTurn.tapZones,
      write: (state, value) => {
        state.pageTurn = { ...state.pageTurn, tapZones: value as PageTurnTapZones };
      },
    },
    {
      path: "reading.pageTurn.tapZoneWidth",
      section: "reading",
      label: "Tap zone width",
      description: `${PAGE_TURN_DEVICE_LOCAL} Share of the reader's width each side zone covers: narrow 20%, medium 30%, wide 40%. Has no effect while tapZones is off.`,
      kind: "enum",
      supportedTargets: ["global"],
      options: PAGE_TURN_TAP_ZONE_WIDTHS.map((value) => ({ value, label: value })),
      read: (state) => state.pageTurn.tapZoneWidth,
      write: (state, value) => {
        state.pageTurn = { ...state.pageTurn, tapZoneWidth: value as PageTurnTapZoneWidth };
      },
    },
    {
      path: "reading.pageTurn.volumeKeys",
      section: "reading",
      label: "Turn pages with the volume keys",
      description: `${PAGE_TURN_DEVICE_LOCAL} Android only — other platforms cannot capture the volume buttons, so the value has no effect there. While a book is open the keys turn pages instead of changing the volume, and are handed back whenever a text field has focus. While a text-unit reading mode (such as sentence stepping) is on, the keys step its units regardless of this switch.`,
      kind: "boolean",
      supportedTargets: ["global"],
      read: (state) => state.pageTurn.volumeKeys,
      write: (state, value) => {
        state.pageTurn = { ...state.pageTurn, volumeKeys: value as boolean };
      },
    },
    {
      path: "reading.pageTurn.volumeKeyDirection",
      section: "reading",
      label: "Volume key direction",
      description: `${PAGE_TURN_DEVICE_LOCAL} Android only. Which volume key reads on; the other steps back. Applies to page turns and to text-unit stepping alike.`,
      kind: "enum",
      supportedTargets: ["global"],
      options: [
        { value: "down-forward", label: "Volume down reads on" },
        { value: "up-forward", label: "Volume up reads on" },
      ] satisfies { value: VolumeKeyDirection; label: string }[],
      read: (state) => state.pageTurn.volumeKeyDirection,
      write: (state, value) => {
        state.pageTurn = {
          ...state.pageTurn,
          volumeKeyDirection: value as VolumeKeyDirection,
        };
      },
    },
  ];
}

/** Smart selection. Global-only like page turning: a selection habit belongs to the device, not to one book. */
function selectionDefinitions(): SettingDefinition[] {
  return [
    {
      path: "reading.selection.snapToText",
      section: "reading",
      label: "Smart selection",
      description:
        "Device-local; applies to every book and is never overridden per book. When on, a text selection made by hand snaps to what it nearly covers: an edge a character or two (one word in English) short of or past a sentence or clause boundary moves onto it, a selection shaped like whole sentences takes its closing punctuation and quotes, a word cut in half is completed, and in paged layouts a selection the page edge cut off mid-sentence continues to the end of its sentence (and paragraph, when it began with the paragraph). Short selections, quotations and phrases inside a sentence are left as selected. Where a snapped selection keeps draggable handles (Android), dragging them again keeps the adjustment. Every selection action (highlight, note, copy, look up, Ask AI) uses the snapped text. PDF text is only trimmed and word-completed.",
      kind: "boolean",
      supportedTargets: ["global"],
      read: (state) => state.selection.snapToText,
      write: (state, value) => {
        state.selection = { ...state.selection, snapToText: value as boolean };
      },
    },
  ];
}

const HEADER_FOOTER_DEVICE_LOCAL =
  "Device-local reader header/footer; applies to every book and is never overridden per book.";

const HEADER_FOOTER_ITEM_LABELS: Record<HeaderFooterCoreItem, string> = {
  chapter: "Chapter title",
  bookTitle: "Book title",
  progress: "Reading progress",
  pages: "Page numbers",
  time: "Clock time",
  battery: "Battery level",
};

/** Header/footer info strips. Paths sit with the menu surfaces but are
 *  global-only: display habits belong to the device, not to one book. */
function headerFooterDefinitions(): SettingDefinition[] {
  return [
    {
      path: "menus.headerFooter.enabled",
      section: "menus",
      label: "Header and footer strips",
      description: `${HEADER_FOOTER_DEVICE_LOCAL} Thin info strips above and below the page; on Android/iOS they stand in for the system status bar the immersive reader hides. Defaults on for Android/iOS and off on desktop.`,
      kind: "boolean",
      supportedTargets: ["global"],
      read: (state) => state.headerFooter.enabled,
      write: (state, value) => {
        state.headerFooter = { ...state.headerFooter, enabled: value as boolean };
      },
    },
    ...HEADER_FOOTER_POSITIONS.map(
      (position): SettingDefinition => ({
        path: `menus.headerFooter.${position}`,
        section: "menus",
        label: `Header/footer: ${position}`,
        description: `${HEADER_FOOTER_DEVICE_LOCAL} Ordered item ids placed in the ${position} strip position; listing an item here removes it from every other position, and an item in no list is hidden. battery has no effect on desktop, which never reports a battery.`,
        kind: "id-list",
        supportedTargets: ["global"],
        options: (state) => [
          ...HEADER_FOOTER_ITEMS.map((item) => ({ value: item, label: HEADER_FOOTER_ITEM_LABELS[item] })),
          ...state.readerStatus.map((item) => ({
            value: item.key,
            label: contributionText(item.title),
            source: "plugin" as const,
            pluginName: contributionText(item.pluginName),
          })),
        ],
        read: (state) => state.headerFooter.slots[position],
        validate: (value, state) => {
          const ids = menuListValue(`menus.headerFooter.${position}`, value);
          const knownIds = new Set<string>([
            ...HEADER_FOOTER_ITEMS,
            ...state.readerStatus.map((item) => item.key),
            // Placed by a plugin that is not running now: what was read can be written back.
            ...HEADER_FOOTER_POSITIONS.flatMap((p) => state.headerFooter.slots[p]),
          ]);
          const unknown = ids.filter((id) => !knownIds.has(id));
          if (unknown.length > 0) {
            throw new Error(
              `menus.headerFooter.${position}: unknown ids ${unknown.join(", ")} — use ids from this path's options`,
            );
          }
          return ids;
        },
        write: (state, value) => {
          const ids = value as HeaderFooterItem[];
          const adopted = new Set(ids);
          const slots = {} as Record<HeaderFooterPosition, HeaderFooterItem[]>;
          for (const p of HEADER_FOOTER_POSITIONS) {
            slots[p] = p === position ? ids : state.headerFooter.slots[p].filter((id) => !adopted.has(id));
          }
          state.headerFooter = { ...state.headerFooter, slots };
        },
      }),
    ),
  ];
}

const MENU_SURFACE_SETTINGS: Array<{
  surface: MenuSurface;
  label: string;
  description?: string;
  overflowDescription?: string;
}> = [
  {
    surface: "primaryNav",
    label: "Primary navigation",
    description:
      "The centered destination switcher; 1–4 visible destinations, in order. Each destination (page) is in the primary navigation or in the shelf header, never both",
    overflowDescription:
      "The destinations not in the primary navigation — they live in the shelf header. Listing one here moves it there (to its overflow menu unless already placed)",
  },
  {
    surface: "shelfHeader",
    label: "Shelf header",
    description: "Placing a destination (page) here takes it out of the primary navigation",
  },
  { surface: "readerHeader", label: "Reader header" },
  {
    surface: "readerToolbar",
    label: "Reader toolbar (phone)",
    description:
      "The reader's bottom toolbar at phone widths; items that do not fit the width join the top bar's overflow menu",
  },
  { surface: "selection", label: "Selection menu" },
  {
    surface: "agentComposer",
    label: "Agent page message field",
    description:
      "Beside the message field on the Agent page: adding images, the reader's saved questions, and plugins' actions",
    overflowDescription: "Behind the message field's + menu",
  },
  {
    surface: "readerComposer",
    label: "Book chat message field",
    description:
      "Beside the message field of a book's chat: adding images, the reader's saved questions, and plugins' actions",
    overflowDescription: "Behind the message field's + menu",
  },
];

function menuListValue(path: string, value: SettingValue): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new Error(`${path} must be an array of item ids`);
  }
  if (new Set(value).size !== value.length) {
    throw new Error(`${path} must not repeat ids`);
  }
  return value;
}

function describeArrangementError(path: string, error: MenuArrangementError): string {
  const surface = error.surface === "primaryNav" ? "the primary navigation" : `menus.${error.surface}`;
  return error.rule === "minVisible"
    ? `${path} would leave fewer than ${error.limit} visible item(s) in ${surface}`
    : `${path} would exceed ${error.limit} visible items in ${surface}`;
}

function menuListDefinition(
  surface: MenuSurface,
  zone: "visible" | "overflow",
  surfaceLabel: string,
  description?: string,
): SettingDefinition {
  const path = `menus.${surface}.${zone}`;
  return {
    path,
    section: "menus",
    label:
      zone === "visible"
        ? `${surfaceLabel} — shown`
        : surface === "primaryNav"
          ? `${surfaceLabel} — not shown (in the shelf header)`
          : `${surfaceLabel} — overflow menu`,
    ...(description ? { description } : {}),
    kind: "id-list",
    options: (draft) =>
      knownSurfaceItems(surface, draft.menus.sources).map((item) => ({
        value: item.id,
        label: item.label,
        source: item.source,
        ...(item.pluginName ? { pluginName: item.pluginName } : {}),
      })),
    supportedTargets: GLOBAL_TARGETS,
    read: (draft) => resolvedSurfaceLayout(surface, draft.menus.config, draft.menus.sources)[zone],
    validate: (value, draft) => {
      const ids = menuListValue(path, value);
      const known = new Set(knownSurfaceItems(surface, draft.menus.sources).map((item) => item.id));
      const unknown = ids.filter((id) => !known.has(id));
      if (unknown.length > 0) {
        throw new Error(`${path}: unknown ids ${unknown.join(", ")} — use ids from this path's options`);
      }
      const rules = SURFACE_RULES[surface];
      if (zone === "visible") {
        if (ids.length < rules.minVisible) {
          throw new Error(`${path} needs at least ${rules.minVisible} item(s)`);
        }
        if (rules.maxVisible !== null && ids.length > rules.maxVisible) {
          throw new Error(`${path} allows at most ${rules.maxVisible} items`);
        }
      }
      return ids;
    },
    write: (draft, value) => {
      const ids = value as string[];
      const sibling = zone === "visible" ? "overflow" : "visible";
      // Work from the RESOLVED layout (what read reported), so items the
      // stored config never placed still move coherently.
      const current = resolvedSurfaceLayout(surface, draft.menus.config, draft.menus.sources);
      // "This zone contains exactly these": anything evicted moves to the
      // other zone (hide = drop from visible → lands in overflow), anything
      // adopted leaves it.
      const evicted = current[zone].filter((id) => !ids.includes(id));
      const siblingIds = [
        ...current[sibling].filter((id) => !ids.includes(id)),
        ...evicted.filter((id) => !current[sibling].includes(id)),
      ];
      // The move can reshape BOTH zones, and a destination placed on one
      // shared surface leaves the other — arrangeSurface re-checks the rules
      // of every surface it touches.
      const arrangement = arrangeSurface(
        draft.menus.config,
        menuCatalog(draft.menus.sources),
        surface,
        zone === "visible" ? { visible: ids, overflow: siblingIds } : { visible: siblingIds, overflow: ids },
      );
      if (!arrangement.ok) throw new Error(describeArrangementError(path, arrangement.error));
      draft.menus.config = arrangement.config;
    },
  };
}

/** Path segments must fit the settings tool's dotted-path grammar. */
const PATH_SEGMENT_RE = /^[a-z][a-zA-Z0-9-]*$/;

function pluginFieldDefinition(plugin: AgentPluginSettings, field: PluginFormField): SettingDefinition | null {
  // Credentials never enter the agent's settings surface.
  if (field.kind === "secret") return null;
  if (!PATH_SEGMENT_RE.test(plugin.pluginId) || !PATH_SEGMENT_RE.test(field.id)) {
    return null;
  }
  const path = `plugins.${plugin.pluginId}.${field.id}`;
  const fieldLabel = contributionText(field.label);
  // A dynamicOptions select resolves its options at runtime inside the
  // plugin — statically it is a free string, not an enumerable set.
  const dynamicSelect = field.kind === "select" && field.dynamicOptions === true;
  const kind =
    field.kind === "toggle" || field.kind === "checkbox"
      ? ("boolean" as const)
      : (field.kind === "select" && !dynamicSelect) || field.kind === "choice"
        ? ("enum" as const)
        : field.kind === "number"
          ? ("number" as const)
          : field.kind === "multiChoice"
            ? ("id-list" as const)
            : ("string" as const);
  const hasDefault = field.value !== undefined;
  const helperText = "helperText" in field && field.helperText ? contributionText(field.helperText) : undefined;
  // Model-facing format notes, in English like every catalog description.
  const formatNote =
    field.kind === "time"
      ? "A time of day as HH:MM (24-hour)."
      : field.kind === "date"
        ? `A calendar date as YYYY-MM-DD${
            field.min && field.max
              ? `, from ${field.min} to ${field.max}`
              : field.min
                ? `, on or after ${field.min}`
                : field.max
                  ? `, on or before ${field.max}`
                  : ""
          }; "" leaves it unset.`
        : field.kind === "multiChoice"
          ? `The selected option values${field.minSelected ? `, at least ${field.minSelected}` : ""}.`
          : (field.kind === "text" || field.kind === "textarea") && field.maxLength !== undefined
            ? `At most ${field.maxLength} characters.`
            : undefined;
  const description = [helperText, formatNote].filter(Boolean).join(" ");
  return {
    path,
    section: "plugins",
    label: `${contributionText(plugin.pluginName)} — ${fieldLabel}`,
    ...(description ? { description } : {}),
    kind,
    ...(dynamicSelect ? { dynamicOptions: true } : {}),
    ...(hasDefault ? {} : { nullable: true }),
    ...((kind === "enum" || kind === "id-list") && "options" in field
      ? {
          options: field.options.map((choice) => ({
            value: choice.value,
            label: contributionText(choice.label),
            source: "plugin" as const,
            pluginName: contributionText(plugin.pluginName),
          })),
        }
      : {}),
    supportedTargets: GLOBAL_TARGETS,
    read: (draft) => draft.pluginSettings.values[plugin.pluginId]?.[field.id] ?? field.value ?? null,
    validate: (value) => {
      if (value === null) return value;
      if (kind === "boolean" && typeof value !== "boolean") {
        throw new Error(`${path} must be a boolean`);
      }
      if (kind === "string" && typeof value !== "string") {
        throw new Error(`${path} must be a string`);
      }
      if (field.kind === "time" && !isTimeOfDay(value)) {
        throw new Error(`${path} must be a time of day as HH:MM (24-hour)`);
      }
      if (field.kind === "date") {
        const violation = dateSettingViolation(field, value);
        if (violation?.kind === "not-a-date") throw new Error(`${path} must be a calendar date as YYYY-MM-DD or ""`);
        if (violation?.kind === "out-of-range") {
          throw new Error(
            violation.min !== undefined && (value as string) < violation.min
              ? `${path} must be on or after ${violation.min}`
              : `${path} must be on or before ${violation.max}`,
          );
        }
      }
      if (field.kind === "text" || field.kind === "textarea") {
        const violation = textLengthViolation(field.maxLength, value);
        if (violation) throw new Error(`${path} must be at most ${violation.maxLength} characters`);
      }
      if (field.kind === "multiChoice") {
        const result = multiChoiceSettingValue(field, value);
        if (result.ok) return result.value;
        const { violation } = result;
        throw new Error(
          violation.kind === "not-a-list"
            ? `${path} must be a list of option values`
            : violation.kind === "unknown"
              ? `${path}: unknown options ${violation.values.join(", ")} — use values from this path's options`
              : `${path} needs at least ${violation.minSelected} selected option(s)`,
        );
      }
      if (kind === "enum") {
        const choices = "options" in field ? field.options.map((choice) => choice.value) : [];
        if (typeof value !== "string" || !choices.includes(value)) {
          throw new Error(`${path} must be one of: ${choices.join(", ")}`);
        }
      }
      if (kind === "number") {
        const violation = numberSettingViolation(field.kind === "number" ? field : {}, value);
        if (violation?.kind === "not-a-number") throw new Error(`${path} must be a number`);
        if (violation?.kind === "out-of-range") {
          throw new Error(
            violation.min !== undefined && (value as number) < violation.min
              ? `${path} must be at least ${violation.min}`
              : `${path} must be at most ${violation.max}`,
          );
        }
      }
      return value;
    },
    write: (draft, value) => {
      const current = {
        ...draft.pluginSettings.values[plugin.pluginId],
      };
      // null resets an optional field back to unset (the declared default).
      if (value === null) delete current[field.id];
      else current[field.id] = value as PluginFormValues[string];
      draft.pluginSettings.values = {
        ...draft.pluginSettings.values,
        [plugin.pluginId]: current,
      };
    },
  };
}

export function buildSettingDefinitions(draft: SettingsDraft): SettingDefinition[] {
  const definitions: SettingDefinition[] = [
    ...contentPreferenceDefinitions(),
    ...shelfPreferenceDefinitions(GROUPS),
    ...shortcutPreferenceDefinitions(draft),
    globalDefinition({
      path: "general.startView",
      section: "general",
      label: "Start view",
      kind: "enum",
      options: [option("shelf", "Shelf"), option("resume", "Resume reading")],
      read: (state) => state.general.startView,
      write: (state, value) => {
        state.general.startView = value as GeneralSettings["startView"];
      },
    }),
    globalDefinition({
      path: "general.language",
      section: "general",
      label: "Language",
      kind: "enum",
      options: LOCALES.map((locale) => option(locale, LOCALE_LABELS[locale])),
      read: (state) => state.general.language ?? detectInitialLocale(null),
      write: (state, value) => {
        state.general.language = value as GeneralSettings["language"];
      },
    }),
    ...(
      [
        ["general.crashPrompt", "Ask to send a report after a crash", "crashPrompt"],
        ["general.launchAtStartup", "Launch at startup", "launchAtStartup"],
        ["general.fileAssociations", "Open book files with ReadAware", "fileAssociations"],
        ["general.autoUpdate", "Automatic updates", "autoUpdate"],
        ["general.whatsNewDialog", "Show release notes after updating", "whatsNewDialog"],
        ["general.receiveReminders", "Ring reminders on this device", "receiveReminders"],
        [
          "general.keepRunningInBackground",
          "Keep running in the background when the window closes",
          "keepRunningInBackground",
        ],
        ["general.readingNotifications", "Send reading notifications on this device", "readingNotifications"],
        ["general.readingDailySummary", "Evening summary of a day's reading", "readingDailySummary"],
        ["general.readingWeeklyReview", "Weekly reading review on Sunday", "readingWeeklyReview"],
        ["general.readingIdleNudge", "A nudge after a few days without reading", "readingIdleNudge"],
      ] as const
    ).map(([path, label, key]) =>
      globalDefinition({
        path,
        section: "general",
        label,
        kind: "boolean",
        read: (state) => state.general[key],
        write: (state, value) => {
          state.general[key] = value as boolean;
        },
      }),
    ),
    globalDefinition({
      path: "general.readingNotificationTime",
      section: "general",
      label: "Time reading notifications come",
      description: "Local 24-hour HH:MM.",
      kind: "string",
      read: (state) => state.general.readingNotificationTime,
      validate: (value) => {
        if (!isTimeOfDay(value))
          throw new Error("general.readingNotificationTime must be a time of day as HH:MM (24-hour)");
        return value;
      },
      write: (state, value) => {
        state.general.readingNotificationTime = value as string;
      },
    }),
    globalDefinition({
      path: "appearance.theme",
      section: "appearance",
      label: "App theme",
      kind: "enum",
      options: appThemeOptions,
      read: (state) => state.appearance.theme,
      write: (state, value) => {
        state.appearance.theme = value as AppThemePreference;
      },
    }),
    globalDefinition({
      path: "appearance.motion",
      section: "appearance",
      label: "Motion",
      kind: "enum",
      options: [option("system", "Follow system"), option("reduced", "Reduced")],
      read: (state) => state.appearance.motion,
      write: (state, value) => {
        state.appearance.motion = value as AppSettings["motion"];
      },
    }),
    globalDefinition({
      path: "appearance.eink",
      section: "appearance",
      label: "E-ink mode",
      description:
        "Device-local; never synced. on: every animation off, black-on-white chrome and book pages, no dimmed backdrops or shadows — for e-paper displays. auto: on when this device is detected as e-ink. While on, the app theme and page color choices are kept but not applied.",
      kind: "enum",
      options: [option("auto", "Detect"), option("on", "On"), option("off", "Off")],
      read: (state) => state.appearance.eink,
      write: (state, value) => {
        state.appearance.eink = value as AppSettings["eink"];
      },
    }),
    readingDefinition({
      path: "reading.theme",
      label: "Page theme",
      kind: "enum",
      options: readerThemeOptions,
      read: (state, target) => readingPrefs(state, target).theme,
      write: (state, value, target) => {
        writeReading(state, target, (current) =>
          applyReaderThemeSelection(current, value as ReaderThemePreference, state.pluginThemes),
        );
      },
    }),
    readingDefinition({
      path: "reading.fontFamily",
      label: "Font family",
      description: "Use a catalog option, or a system font as system:<family>.",
      kind: "string",
      options: fontOptions,
      read: (state, target) => readingPrefs(state, target).fontFamily,
      validate: (value, state) => cleanFontFamily(value, state),
      write: (state, value, target) => {
        writeReading(state, target, (current) => ({
          ...current,
          fontFamily: value as ReaderFontFamily,
        }));
      },
    }),
    ...(
      [
        ["reading.textAlign", "Text alignment", "textAlign", ["book", "start", "justify"]],
        ["reading.textIndent", "First-line indent", "textIndent", ["book", "none", "two"]],
        ["reading.typographyMode", "Typography values", "typographyMode", ["preset", "custom"]],
        ["reading.fixedLayoutColor", "Fixed-layout page colors", "fixedLayoutColor", ["theme", "original"]],
        [
          "reading.fontSize",
          "Font size",
          "fontSize",
          ["xx-small", "x-small", "small", "medium", "large", "x-large", "xx-large", "xxx-large"],
        ],
        [
          "reading.fontWeight",
          "Font weight",
          "fontWeight",
          ["light", "regular", "medium", "semibold", "bold", "extra-bold", "black"],
        ],
        ["reading.lineSpacing", "Line spacing", "lineSpacing", ["compact", "comfortable", "relaxed"]],
        ["reading.paragraphSpacing", "Paragraph spacing", "paragraphSpacing", ["tight", "normal", "loose"]],
        [
          "reading.pageMargins",
          "Page margins (wide = narrowest text)",
          "pageMargins",
          ["narrow", "slim", "medium", "wide"],
        ],
        ["reading.readingMode", "Reading mode", "readingMode", ["scroll", "paginated-single", "paginated-double"]],
        [
          "reading.fixedLayoutReadingMode",
          "Reading mode for fixed-layout books (PDF, comics)",
          "fixedLayoutReadingMode",
          ["scroll", "paginated-single", "paginated-double"],
        ],
      ] as const
    ).map(([path, label, key, values]) =>
      readingDefinition({
        path,
        label,
        kind: "enum",
        options: enumOptions(values),
        read: (state, target) => readingPrefs(state, target)[key],
        write: (state, value, target) => {
          writeReading(state, target, (current) => ({
            ...current,
            [key]: value,
          }));
        },
      }),
    ),
    readingDefinition({
      path: "reading.scrollHeaderFooter",
      label: "Header and footer in scroll mode",
      description:
        "Show the header and footer strips in books read in scroll mode, PDFs and comics included. Off: scrolled text has the whole window. On: the strips step aside while the text scrolls and return at rest. No effect in paginated modes or while menus.headerFooter.enabled is off.",
      kind: "boolean",
      read: (state, target) => readingPrefs(state, target).scrollHeaderFooter,
      write: (state, value, target) => {
        writeReading(state, target, (current) => ({ ...current, scrollHeaderFooter: value as boolean }));
      },
    }),
    // Exact typography values: applied only while reading.typographyMode is
    // "custom" — writing one seeds the custom object from the live presets
    // when absent, but never flips the mode itself.
    ...(
      [
        ["reading.custom.fontSize", "Custom font size (px)", "fontSizePx", "px"],
        ["reading.custom.lineHeight", "Custom line height", "lineHeight", ""],
        ["reading.custom.paragraphSpacing", "Custom paragraph spacing (em)", "paragraphSpacingEm", "em"],
        ["reading.custom.pageMargins", "Custom page margins (%)", "pageMarginPercent", "%"],
        ["reading.custom.textIndent", "Custom first-line indent (em)", "textIndentEm", "em"],
      ] as const
    ).map(([path, label, key, unit]) => {
      const limits = READER_CUSTOM_TYPOGRAPHY_LIMITS[key];
      const range = `${limits.min}–${limits.max}${unit ? ` ${unit}` : ""}, step ${limits.step}`;
      return readingDefinition({
        path,
        label,
        description: `Applies only while reading.typographyMode is "custom". Range ${range}.`,
        kind: "number",
        nullable: key === "textIndentEm",
        read: (state, target) => {
          const prefs = readingPrefs(state, target);
          const language = target.kind === "book" ? state.bookLanguages?.[target.bookId] : undefined;
          return (prefs.customTypography ?? customTypographyFromPresets(prefs, currentPageContext(language)))[key];
        },
        validate: (value) => {
          if (value === null) {
            if (key === "textIndentEm") return null;
            throw new Error(`${path} must be a number`);
          }
          const violation = numberSettingViolation(limits, value);
          if (violation) {
            throw new Error(
              violation.kind === "not-a-number"
                ? `${path} must be a number${key === "textIndentEm" ? " or null" : ""}`
                : `${path} must be between ${limits.min} and ${limits.max}`,
            );
          }
          return snapCustomTypographyValue(key, value as number);
        },
        write: (state, value, target) => {
          writeReading(state, target, (current, language) => ({
            ...current,
            customTypography: {
              ...(current.customTypography ?? customTypographyFromPresets(current, currentPageContext(language))),
              [key]: value,
            },
          }));
        },
      });
    }),
    ...pageTurnDefinitions(),
    ...selectionDefinitions(),
    ...headerFooterDefinitions(),
    ...(
      [
        ["ai.preferences.buildMemory", "Build memory", "buildMemory"],
        ["ai.preferences.followStreaming", "Follow streaming", "followStreaming"],
      ] as const
    ).map(([path, label, key]) =>
      globalDefinition({
        path,
        section: "ai",
        label,
        kind: "boolean",
        read: (state) => state.aiPreferences[key],
        write: (state, value) => {
          state.aiPreferences[key] = value as boolean;
        },
      }),
    ),
    globalDefinition({
      path: "ai.connection.configured",
      section: "ai",
      label: "Connection configured",
      kind: "boolean",
      read: (state) => Boolean(state.aiConfig),
    }),
    globalDefinition({
      path: "ai.connection.credentialConfigured",
      section: "ai",
      label: "Credential configured",
      kind: "boolean",
      read: (state) => Boolean(state.aiConfig?.apiKey),
    }),
  ];

  for (const { surface, label, description, overflowDescription } of MENU_SURFACE_SETTINGS) {
    definitions.push(
      menuListDefinition(surface, "visible", label, description),
      menuListDefinition(surface, "overflow", label, overflowDescription),
    );
  }

  for (const plugin of draft.pluginSettings.declared) {
    for (const field of plugin.fields) {
      const definition = pluginFieldDefinition(plugin, field);
      if (definition) definitions.push(definition);
    }
  }

  if (!draft.aiConfig) return definitions;

  const thinkingOptions = enumOptions([...THINKING_LEVELS]);
  const separateFastModel = Boolean(draft.aiConfig.fastModel && draft.aiConfig.fastModel !== draft.aiConfig.model);
  definitions.push(
    globalDefinition({
      path: "ai.connection.provider",
      section: "ai",
      label: "Provider",
      kind: "string",
      read: (state) => state.aiConfig?.provider ?? "",
    }),
    globalDefinition({
      path: "ai.connection.primaryModel",
      section: "ai",
      label: "Primary model",
      kind: "string",
      read: (state) => state.aiConfig?.model ?? "",
      validate: (value) => cleanModel(value, "ai.connection.primaryModel"),
      write: (state, value) => {
        state.aiConfig = nextAIConfig(state.aiConfig, {
          primaryModel: value as string,
        });
      },
    }),
    globalDefinition({
      path: "ai.connection.fastModel",
      section: "ai",
      label: "Fast model override",
      description: "Null makes Fast follow the Primary model.",
      kind: "string",
      nullable: true,
      read: (state) => {
        const config = state.aiConfig;
        if (!config) return null;
        return config.fastModel && config.fastModel !== config.model ? config.fastModel : null;
      },
      validate: (value) => (value === null ? null : cleanModel(value, "ai.connection.fastModel")),
      write: (state, value) => {
        state.aiConfig = nextAIConfig(state.aiConfig, {
          fastModel: value as string | null,
        });
      },
    }),
    globalDefinition({
      path: "ai.connection.thinkingLevel",
      section: "ai",
      label: "Thinking effort",
      kind: "enum",
      options: thinkingOptions,
      read: (state) => state.aiConfig?.thinkingLevel ?? DEFAULT_THINKING_LEVEL,
      validate: assertThinkingLevel,
      write: (state, value) => {
        state.aiConfig = nextAIConfig(state.aiConfig, {
          thinkingLevel: value as ThinkingLevel,
        });
      },
    }),
  );

  if (separateFastModel) {
    definitions.push(
      globalDefinition({
        path: "ai.connection.fastThinkingLevel",
        section: "ai",
        label: "Fast thinking effort",
        kind: "enum",
        options: thinkingOptions,
        read: (state) => state.aiConfig?.fastThinkingLevel ?? DEFAULT_THINKING_LEVEL,
        validate: assertThinkingLevel,
        write: (state, value) => {
          state.aiConfig = nextAIConfig(state.aiConfig, {
            fastThinkingLevel: value as ThinkingLevel,
          });
        },
      }),
    );
  }

  if (draft.aiConfig.provider === "custom") {
    definitions.push(
      globalDefinition({
        path: "ai.connection.custom.endpointConfigured",
        section: "ai",
        label: "Custom endpoint configured",
        kind: "boolean",
        read: (state) => Boolean(state.aiConfig?.customBaseUrl),
      }),
      globalDefinition({
        path: "ai.connection.custom.api",
        section: "ai",
        label: "Custom API format",
        kind: "enum",
        options: [option("openai-completions", "Chat Completions"), option("openai-responses", "Responses")],
        read: (state) => state.aiConfig?.customApi ?? "openai-completions",
        write: (state, value) => {
          state.aiConfig = nextAIConfig(state.aiConfig, {
            customApi: value as CustomOpenAIApi,
          });
        },
      }),
      globalDefinition({
        path: "ai.connection.custom.supportsThinking",
        section: "ai",
        label: "Custom provider supports thinking",
        kind: "boolean",
        read: (state) => Boolean(state.aiConfig?.customSupportsThinking),
        write: (state, value) => {
          state.aiConfig = nextAIConfig(state.aiConfig, {
            customSupportsThinking: value as boolean,
          });
        },
      }),
      globalDefinition({
        path: "ai.connection.custom.maxOutputTokens",
        section: "ai",
        label: "Custom max output tokens",
        description: "Null lets the upstream choose its own limit.",
        kind: "integer",
        nullable: true,
        read: (state) => state.aiConfig?.customMaxOutputTokens ?? null,
        validate: (value) => {
          if (value === null) return null;
          if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
            throw new Error("ai.connection.custom.maxOutputTokens must be a positive integer or null");
          }
          return value;
        },
        write: (state, value) => {
          state.aiConfig = nextAIConfig(state.aiConfig, {
            customMaxOutputTokens: value as number | null,
          });
        },
      }),
    );
  }

  return definitions;
}
