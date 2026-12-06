/**
 * The settings dialog's page hierarchy. Core sections are the top level (the
 * desktop rail and the phone section list); each plugin with settings
 * (`hasPluginSettingsPage`) has a page one level below Plugins, reached from
 * the settings button on its row there. Plugin pages stay deep-linkable as `plugin:<id>` — only their
 * place in the navigation is nested — so the workspace contract is unchanged.
 */
import type { CoreSettingsSectionId, SettingsSectionId } from "../../../state/ui";

/** The core section every plugin settings page sits under. */
export const PLUGIN_PAGES_PARENT: CoreSettingsSectionId = "plugins";

export type SettingsPages = {
  /** Core sections available on this platform, in rail order. */
  core: readonly CoreSettingsSectionId[];
  /** `plugin:<id>` keys of the plugin settings pages currently present. */
  plugins: ReadonlySet<SettingsSectionId>;
};

export function isPluginSettingsSection(section: SettingsSectionId): section is `plugin:${string}` {
  return section.startsWith("plugin:");
}

/** Whether `section` names a page that exists right now. */
export function hasSettingsPage(pages: SettingsPages, section: SettingsSectionId): boolean {
  return isPluginSettingsSection(section)
    ? pages.plugins.has(section)
    : pages.core.includes(section as CoreSettingsSectionId);
}

/**
 * The page a navigation target shows. A plugin page that went away (the
 * plugin was disabled or uninstalled, or no longer has settings) falls back
 * to its parent, Plugins; an unavailable core section falls back to the first.
 */
export function resolveSettingsSection(pages: SettingsPages, section: SettingsSectionId): SettingsSectionId {
  if (hasSettingsPage(pages, section)) return section;
  if (isPluginSettingsSection(section) && pages.core.includes(PLUGIN_PAGES_PARENT)) return PLUGIN_PAGES_PARENT;
  return pages.core[0] ?? PLUGIN_PAGES_PARENT;
}

/** The page one level up, or `null` for a top-level core section. */
export function parentSettingsSection(section: SettingsSectionId): CoreSettingsSectionId | null {
  return isPluginSettingsSection(section) ? PLUGIN_PAGES_PARENT : null;
}

/** The top-level section that represents `section` in the rail. */
export function railSettingsSection(section: SettingsSectionId): CoreSettingsSectionId {
  return parentSettingsSection(section) ?? (section as CoreSettingsSectionId);
}

/**
 * Whether moving from `from` to `to` reads as going forward: down the rail,
 * or into a page from its parent. Going back up to the parent is backward.
 */
export function isForwardSettingsMove(pages: SettingsPages, from: SettingsSectionId, to: SettingsSectionId): boolean {
  const position = (section: SettingsSectionId) =>
    pages.core.indexOf(railSettingsSection(section)) + (parentSettingsSection(section) ? 0.5 : 0);
  return position(to) > position(from);
}
