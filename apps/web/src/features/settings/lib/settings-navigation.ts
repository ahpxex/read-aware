/**
 * The settings dialog's page hierarchy. Core sections are the top level (the
 * desktop rail and the phone section list). One level below stand each
 * installed plugin's page, under Plugins, and the pages a few core sections
 * keep what is set once and rarely again on (`SETTINGS_SUBPAGES`); all are
 * opened from a row of the page above. A plugin page the reader pinned is
 * top-level too, listed after the core sections in pin order.
 *
 * Plugin pages stay deep-linkable as `plugin:<id>`, so the workspace contract
 * is unchanged. A sub-page has no name in it: the outside sees the section it
 * belongs to (`settingsLocationSection`).
 *
 * `reminders` stays a section in that contract but has no page of its own:
 * reminders are a plugin's feature, so it names the page of the plugin that
 * provides them, and Plugins while none does.
 */
import type { CoreSettingsSectionId, SettingsSectionId } from "@/state/ui";

/** The core section every unpinned plugin settings page sits under. */
export const PLUGIN_PAGES_PARENT: CoreSettingsSectionId = "plugins";

export type PluginSettingsSectionId = `plugin:${string}`;

/** The pages one level below a core section. */
export const SETTINGS_SUBPAGES = {
  menus: ["primaryNav", "shelfHeader", "readerHeader", "readerToolbar", "selection", "headerFooter"],
  ai: ["webSearch"],
  about: ["diagnostics"],
} as const satisfies Partial<Record<CoreSettingsSectionId, readonly string[]>>;

type SubpageOf<Section extends keyof typeof SETTINGS_SUBPAGES> =
  `${Section}/${(typeof SETTINGS_SUBPAGES)[Section][number]}`;
export type SettingsSubpageId = {
  [Section in keyof typeof SETTINGS_SUBPAGES]: SubpageOf<Section>;
}[keyof typeof SETTINGS_SUBPAGES];

/** A page the dialog can stand on. */
export type SettingsLocation = SettingsSectionId | SettingsSubpageId;

/** The tabs Reading has in common with the reader's own panel, in their order; a link may open the page on one. */
export const APPEARANCE_TABS = ["text", "layout", "page"] as const;
export type AppearanceTab = (typeof APPEARANCE_TABS)[number];

const SUBPAGE_IDS: ReadonlySet<string> = new Set(
  Object.entries(SETTINGS_SUBPAGES).flatMap(([section, subpages]) => subpages.map((page) => `${section}/${page}`)),
);

export function isSettingsSubpage(location: SettingsLocation): location is SettingsSubpageId {
  return SUBPAGE_IDS.has(location);
}

/** The section a page belongs to, which is what the rest of the app is told is open. */
export function settingsLocationSection(location: SettingsLocation): SettingsSectionId {
  return isSettingsSubpage(location)
    ? (location.slice(0, location.indexOf("/")) as CoreSettingsSectionId)
    : (location as SettingsSectionId);
}

export type SettingsPages = {
  /** Core sections available on this platform, in rail order. */
  core: readonly CoreSettingsSectionId[];
  /** `plugin:<id>` keys of the plugin settings pages currently present. */
  plugins: ReadonlySet<SettingsSectionId>;
  /** The present plugin pages pinned to the rail, in rail order. */
  pinned: readonly PluginSettingsSectionId[];
  /** The page of the plugin that provides reminders, which `reminders` names; null while none does. */
  reminders: PluginSettingsSectionId | null;
};

/** The page a section names: itself, except `reminders` (see above). */
export function settingsPageTarget(pages: SettingsPages, section: SettingsLocation): SettingsLocation {
  return section === "reminders" ? (pages.reminders ?? PLUGIN_PAGES_PARENT) : section;
}

export function isPluginSettingsSection(section: SettingsLocation): section is PluginSettingsSectionId {
  return section.startsWith("plugin:");
}

/** The top-level entries, in rail order: the core sections, then the pinned plugin pages. */
export function railSettingsEntries(pages: SettingsPages): readonly SettingsSectionId[] {
  return [...pages.core, ...pages.pinned];
}

/** Whether `section` names a page that exists right now. */
export function hasSettingsPage(pages: SettingsPages, section: SettingsLocation): boolean {
  return isPluginSettingsSection(section)
    ? pages.plugins.has(section)
    : pages.core.includes(settingsLocationSection(section) as CoreSettingsSectionId);
}

/**
 * The page a navigation target shows. A plugin page that went away (the
 * plugin was uninstalled) falls back to Plugins; an unavailable core section
 * falls back to the first.
 */
export function resolveSettingsSection(pages: SettingsPages, requested: SettingsLocation): SettingsLocation {
  const section = settingsPageTarget(pages, requested);
  if (hasSettingsPage(pages, section)) return section;
  if (isPluginSettingsSection(section) && pages.core.includes(PLUGIN_PAGES_PARENT)) return PLUGIN_PAGES_PARENT;
  return pages.core[0] ?? PLUGIN_PAGES_PARENT;
}

/** The page one level up, or `null` for a top-level page (a core section or a pinned plugin page). */
export function parentSettingsSection(pages: SettingsPages, section: SettingsLocation): CoreSettingsSectionId | null {
  if (isSettingsSubpage(section)) return settingsLocationSection(section) as CoreSettingsSectionId;
  return isPluginSettingsSection(section) && !pages.pinned.includes(section) ? PLUGIN_PAGES_PARENT : null;
}

/** The top-level entry that represents `section` in the rail. */
export function railSettingsSection(pages: SettingsPages, section: SettingsLocation): SettingsSectionId {
  return parentSettingsSection(pages, section) ?? (section as SettingsSectionId);
}

/**
 * Whether moving from `from` to `to` reads as going forward: down the rail,
 * or into a page from its parent. Going back up to the parent is backward.
 */
export function isForwardSettingsMove(pages: SettingsPages, from: SettingsLocation, to: SettingsLocation): boolean {
  const rail = railSettingsEntries(pages);
  const position = (section: SettingsLocation) =>
    rail.indexOf(railSettingsSection(pages, section)) + (parentSettingsSection(pages, section) ? 0.5 : 0);
  return position(to) > position(from);
}
