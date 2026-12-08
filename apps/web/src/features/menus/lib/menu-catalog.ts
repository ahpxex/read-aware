/**
 * The menu catalog: every item each customizable surface can hold right now
 * (core registry + registered plugin contributions + the operating system's
 * text services), and the layouts as
 * rendered. The Customize editor, the app header and the agent's settings
 * catalog all read through here, so they agree on what exists and where it
 * is — including the destination rule in `resolveMenuLayouts`.
 */
// Leaf modules, not the plugins index: the settings domain imports this
// catalog, and the index would pull the plugin runtime into its graph.
import { contributionText } from "../../../i18n/plugin-text";
import { lookupEntryAction } from "../../plugins/lib/plugin-action-state";
import type { TextServices } from "../../../platform/text-services";
import type {
  RegisteredHeaderAction,
  RegisteredReaderMode,
  RegisteredSelectionAction,
} from "../../plugins/lib/plugin-types";
import { CORE_DESTINATIONS, CORE_MENU_ITEMS } from "./menu-registry";
import {
  CORE_DESTINATION_IDS,
  pluginMenuId,
  textAppMenuId,
  resolveMenuLayouts,
  type MenuCatalog,
  type MenuConfig,
  type MenuSurface,
  type SurfaceLayout,
} from "../state/menu-config";

export type MenuSurfaceItem = {
  id: string;
  label: string;
  /** `system`: an app the operating system offers for selected text. */
  source: "builtin" | "plugin" | "system";
  pluginName?: string;
};

/** Everything outside the core registry that defines the known items. */
export type MenuSources = {
  headerActions: RegisteredHeaderAction[];
  selectionActions: RegisteredSelectionAction[];
  textUnitReaderMode: RegisteredReaderMode | null;
  /** What the host offers for selected text: gates Look Up and Share, and
   *  lists the apps (platform/text-services). */
  textServices: TextServices;
};

/** A shelf plugin action that opens a full page — a destination. */
export function isPluginPage(action: RegisteredHeaderAction): boolean {
  return action.surface === "shelf" && action.presentation === "page";
}

/** The plugin contributions a surface offers. Plugin pages count as
 *  destinations, so the primary navigation offers them too. */
function pluginActionsForSurface(
  surface: MenuSurface,
  sources: MenuSources,
): Array<RegisteredHeaderAction | RegisteredSelectionAction> {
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
  }
}

/** Whether the host can perform a built-in: some exist only with a reader
 *  mode or a platform text service behind them. */
function coreItemAvailable(id: string, sources: MenuSources): boolean {
  switch (id) {
    case "core:navigator":
      return sources.textUnitReaderMode !== null;
    case "core:lookUp":
      // Where a lookup plugin shows its entry, the system dictionary is that
      // entry's other source (plugins/lib/lookup-source), not a second item.
      return sources.textServices.lookUp && lookupEntryAction(sources.selectionActions) === null;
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

export function menuCatalog(sources: MenuSources): MenuCatalog {
  const pluginIds = (surface: MenuSurface) =>
    pluginActionsForSurface(surface, sources).map((action) => pluginMenuId(action.key));
  const destinations = [...CORE_DESTINATION_IDS, ...pluginIds("primaryNav")];
  const known = (surface: MenuSurface) => [
    ...coreActionIds(surface, sources),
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
  stats: "Reading stats",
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
  askAI: "Ask AI",
  lookUp: "Look Up (system dictionary)",
  share: "Share",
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
    const labelKey = coreLabelKeys.get(id) ?? id;
    return { id, label: CORE_ITEM_LABELS[labelKey] ?? labelKey, source: "builtin" };
  });
}

/** One surface's layout as rendered (see `resolveMenuLayouts`). */
export function resolvedSurfaceLayout(surface: MenuSurface, config: MenuConfig, sources: MenuSources): SurfaceLayout {
  return resolveMenuLayouts(config, menuCatalog(sources))[surface];
}
