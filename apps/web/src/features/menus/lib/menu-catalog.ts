/**
 * The menu catalog: every item each customizable surface can hold right now
 * (core registry + the reader's saved questions + registered plugin
 * contributions + the operating system's text services), and the layouts as
 * rendered. The Customize editor, the app header and the agent's settings
 * catalog all read through here, so they agree on what exists and where it
 * is — including the destination rule in `resolveMenuLayouts`.
 */
// Leaf modules, not the plugins index: the settings domain imports this
// catalog, and the index would pull the plugin runtime into its graph.
import { contributionText } from "@/i18n/plugin-text";
import type { SavedQuestion } from "@/domain/saved-questions";
import type { TextServices } from "@/platform/text-services";
import type {
  RegisteredComposerAction,
  RegisteredHeaderAction,
  RegisteredReaderMode,
  RegisteredSelectionAction,
} from "@/features/plugins/lib/plugin-types";
import { CORE_DESTINATIONS, CORE_MENU_ITEMS } from "./menu-registry";
import {
  CORE_DESTINATION_IDS,
  isComposerSurface,
  pluginMenuId,
  questionMenuId,
  textAppMenuId,
  resolveMenuLayouts,
  type ComposerSurface,
  type MenuCatalog,
  type MenuConfig,
  type MenuSurface,
  type SurfaceLayout,
} from "../state/menu-config";

export type MenuSurfaceItem = {
  id: string;
  label: string;
  /** `system`: an app the operating system offers for selected text; `user`: a question the reader saved. */
  source: "builtin" | "plugin" | "system" | "user";
  pluginName?: string;
};

/** Everything outside the core registry that defines the known items. */
export type MenuSources = {
  headerActions: RegisteredHeaderAction[];
  selectionActions: RegisteredSelectionAction[];
  composerActions: RegisteredComposerAction[];
  textUnitReaderMode: RegisteredReaderMode | null;
  /** What the host offers for selected text: gates Look Up and Share, and
   *  lists the apps (platform/text-services). */
  textServices: TextServices;
  /** The reader's saved questions, asked of the selected words or in a chat. */
  questions: readonly SavedQuestion[];
};

/** A shelf plugin action that opens a full page — a destination. */
export function isPluginPage(action: RegisteredHeaderAction): boolean {
  return action.surface === "shelf" && action.presentation === "page";
}

/** The plugin actions the message field of one kind of chat offers. */
export function composerActionsOf(
  actions: readonly RegisteredComposerAction[],
  surface: ComposerSurface,
): RegisteredComposerAction[] {
  const chat = surface === "agentComposer" ? "global" : "book";
  return actions.filter((action) => action.chats?.includes(chat) ?? true);
}

/** The plugin contributions a surface offers. Plugin pages count as
 *  destinations, so the primary navigation offers them too. */
function pluginActionsForSurface(
  surface: MenuSurface,
  sources: MenuSources,
): Array<RegisteredHeaderAction | RegisteredSelectionAction | RegisteredComposerAction> {
  switch (surface) {
    case "primaryNav":
      return sources.headerActions.filter(isPluginPage);
    case "shelfHeader":
      return sources.headerActions.filter((action) => action.surface === "shelf");
    case "readerHeader":
    case "readerToolbar":
      return sources.headerActions.filter((action) => action.surface === "reader");
    case "selection":
      return sources.selectionActions;
    case "agentComposer":
    case "readerComposer":
      return composerActionsOf(sources.composerActions, surface);
  }
}

/** Whether the host can perform a built-in: some exist only with a reader
 *  mode or a platform text service behind them. */
function coreItemAvailable(id: string, sources: MenuSources): boolean {
  switch (id) {
    case "core:navigator":
      return sources.textUnitReaderMode !== null;
    case "core:lookUp":
      return sources.textServices.lookUp;
    case "core:share":
      return sources.textServices.share;
    default:
      return true;
  }
}

function coreActionIds(surface: MenuSurface, sources: MenuSources): string[] {
  return CORE_MENU_ITEMS[surface].filter((meta) => coreItemAvailable(meta.id, sources)).map((meta) => meta.id);
}

/** The selection menu's text-processing apps (Android), in label order. */
function textAppIds(surface: MenuSurface, sources: MenuSources): string[] {
  return surface === "selection" ? sources.textServices.apps.map(textAppMenuId) : [];
}

/** Where a saved question can be asked: of selected words, and in a chat. */
export function holdsQuestions(surface: MenuSurface): boolean {
  return surface === "selection" || isComposerSurface(surface);
}

/** The saved questions a surface offers, the oldest first. */
function questionIds(surface: MenuSurface, sources: MenuSources): string[] {
  return holdsQuestions(surface) ? sources.questions.map(questionMenuId) : [];
}

export function menuCatalog(sources: MenuSources): MenuCatalog {
  const pluginIds = (surface: MenuSurface) =>
    pluginActionsForSurface(surface, sources).map((action) => pluginMenuId(action.key));
  const destinations = [...CORE_DESTINATION_IDS, ...pluginIds("primaryNav")];
  const known = (surface: MenuSurface) => [
    ...coreActionIds(surface, sources),
    ...questionIds(surface, sources),
    ...pluginIds(surface),
    ...textAppIds(surface, sources),
  ];
  return {
    known: {
      primaryNav: destinations,
      // Shelf plugin actions already include the plugin pages.
      shelfHeader: [...coreActionIds("shelfHeader", sources), ...CORE_DESTINATION_IDS, ...pluginIds("shelfHeader")],
      readerHeader: known("readerHeader"),
      readerToolbar: known("readerToolbar"),
      selection: known("selection"),
      agentComposer: known("agentComposer"),
      readerComposer: known("readerComposer"),
    },
    destinations,
    defaultVisible: {
      selection: sources.selectionActions
        .filter((action) => action.role === "lookup")
        .map((action) => pluginMenuId(action.key)),
    },
  };
}

/** English labels for the agent-facing catalog, like the rest of it — the
 *  human-facing Customize editor keeps its localized labels separately. */
const CORE_ITEM_LABELS: Record<string, string> = {
  library: "Library",
  agent: "Agent",
  annotations: "Notes",
  stats: "Stats",
  search: "Search",
  import: "Import book",
  importFolder: "Import folder",
  viewControl: "Shelf view",
  settings: "Settings",
  toc: "Table of contents",
  notes: "Notes",
  navigator: "Text-unit navigator",
  appearance: "Appearance",
  chat: "Chat",
  addBookmark: "Add bookmark",
  findInBook: "Find in book",
  copy: "Copy",
  highlight: "Highlight",
  underline: "Underline",
  addNote: "Add note",
  askAI: "Talk this over",
  explainSelection: "Explain selection",
  defineTerm: "Define term",
  translate: "Translate",
  summarizeChapter: "Summarize chapter",
  lookUp: "System dictionary",
  share: "Share",
  image: "Add image",
};

/** All arrangeable items for one surface, in catalog order, with English labels. */
export function knownSurfaceItems(surface: MenuSurface, sources: MenuSources): MenuSurfaceItem[] {
  const coreLabelKeys = new Map<string, string>([
    ...CORE_DESTINATIONS.map((meta) => [meta.id, meta.labelKey] as const),
    ...CORE_MENU_ITEMS[surface].map((meta) => [meta.id, meta.labelKey] as const),
  ]);
  const pluginActions = new Map(
    pluginActionsForSurface(surface, sources).map((action) => [pluginMenuId(action.key), action] as const),
  );
  const textApps = new Map(sources.textServices.apps.map((app) => [textAppMenuId(app), app] as const));
  const questions = new Map(sources.questions.map((question) => [questionMenuId(question), question] as const));
  return menuCatalog(sources).known[surface].map((id): MenuSurfaceItem => {
    const action = pluginActions.get(id);
    if (action) {
      return {
        id,
        label: contributionText(action.title),
        source: "plugin",
        pluginName: contributionText(action.pluginName),
      };
    }
    const app = textApps.get(id);
    if (app) return { id, label: app.label, source: "system" };
    const question = questions.get(id);
    if (question) return { id, label: question.label, source: "user" };
    const labelKey = coreLabelKeys.get(id) ?? id;
    return { id, label: CORE_ITEM_LABELS[labelKey] ?? labelKey, source: "builtin" };
  });
}

/** One surface's layout as rendered (see `resolveMenuLayouts`). */
export function resolvedSurfaceLayout(surface: MenuSurface, config: MenuConfig, sources: MenuSources): SurfaceLayout {
  return resolveMenuLayouts(config, menuCatalog(sources))[surface];
}
