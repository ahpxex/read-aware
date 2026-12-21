/**
 * The settings dialog's page hierarchy. Core sections are the top level (the
 * desktop rail and the phone section list); each installed plugin has a page
 * one level below Plugins, reached from its row there. A plugin page the
 * reader pinned is top-level too, listed after the core sections in pin order.
 * Plugin pages stay deep-linkable as `plugin:<id>` — only their place in the
 * navigation changes — so the workspace contract is unchanged.
 *
 * `reminders` stays a section in that contract but has no page of its own:
 * reminders are a plugin's feature, so it names the page of the plugin that
 * provides them, and Plugins while none does.
 */
import type { CoreSettingsSectionId, SettingsSectionId } from "@/state/ui";

/** The core section every unpinned plugin settings page sits under. */
export const PLUGIN_PAGES_PARENT: CoreSettingsSectionId = "plugins";

export type PluginSettingsSectionId = `plugin:${string}`;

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
export function settingsPageTarget(pages: SettingsPages, section: SettingsSectionId): SettingsSectionId {
  return section === "reminders" ? (pages.reminders ?? PLUGIN_PAGES_PARENT) : section;
}

export function isPluginSettingsSection(section: SettingsSectionId): section is PluginSettingsSectionId {
  return section.startsWith("plugin:");
}

/** The top-level entries, in rail order: the core sections, then the pinned plugin pages. */
export function railSettingsEntries(pages: SettingsPages): readonly SettingsSectionId[] {
  return [...pages.core, ...pages.pinned];
}

/** Whether `section` names a page that exists right now. */
export function hasSettingsPage(pages: SettingsPages, section: SettingsSectionId): boolean {
  return isPluginSettingsSection(section)
    ? pages.plugins.has(section)
    : pages.core.includes(section as CoreSettingsSectionId);
}

/**
 * The page a navigation target shows. A plugin page that went away (the
 * plugin was uninstalled) falls back to Plugins; an unavailable core section
 * falls back to the first.
 */
export function resolveSettingsSection(pages: SettingsPages, requested: SettingsSectionId): SettingsSectionId {
  const section = settingsPageTarget(pages, requested);
  if (hasSettingsPage(pages, section)) return section;
  if (isPluginSettingsSection(section) && pages.core.includes(PLUGIN_PAGES_PARENT)) return PLUGIN_PAGES_PARENT;
  return pages.core[0] ?? PLUGIN_PAGES_PARENT;
}

/** The page one level up, or `null` for a top-level page (a core section or a pinned plugin page). */
export function parentSettingsSection(pages: SettingsPages, section: SettingsSectionId): CoreSettingsSectionId | null {
  return isPluginSettingsSection(section) && !pages.pinned.includes(section) ? PLUGIN_PAGES_PARENT : null;
}

/** The top-level entry that represents `section` in the rail. */
export function railSettingsSection(pages: SettingsPages, section: SettingsSectionId): SettingsSectionId {
  return parentSettingsSection(pages, section) ?? section;
}

/**
 * Whether moving from `from` to `to` reads as going forward: down the rail,
 * or into a page from its parent. Going back up to the parent is backward.
 */
export function isForwardSettingsMove(pages: SettingsPages, from: SettingsSectionId, to: SettingsSectionId): boolean {
  const rail = railSettingsEntries(pages);
  const position = (section: SettingsSectionId) =>
    rail.indexOf(railSettingsSection(pages, section)) + (parentSettingsSection(pages, section) ? 0.5 : 0);
  return position(to) > position(from);
}
