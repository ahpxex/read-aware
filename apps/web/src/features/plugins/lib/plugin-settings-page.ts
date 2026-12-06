/**
 * Whether an installed plugin has a settings page (`plugin:<id>`, nested under
 * Settings → Plugins). One rule for the gear on its Plugins row, the settings
 * dialog's page set and workspace navigation targets.
 */
import { showsPluginBookAccess } from "./plugin-book-access";
import type { InstalledPlugin } from "./plugin-types";

/**
 * The plugin's own settings — its declared form or a page it registered —
 * exist only while it is enabled. Book access is the host's and is edited
 * whether or not the plugin runs, so it keeps the page present on its own,
 * including while a grant change restarts the plugin.
 */
export function hasPluginSettingsPage(plugin: InstalledPlugin, registeredPagePluginIds: ReadonlySet<string>): boolean {
  return hasPluginOwnSettings(plugin, registeredPagePluginIds) || showsPluginBookAccess(plugin);
}

/** Whether the page shows settings the plugin itself provides. */
export function hasPluginOwnSettings(plugin: InstalledPlugin, registeredPagePluginIds: ReadonlySet<string>): boolean {
  return (
    plugin.enabled && (Boolean(plugin.manifest.settings?.length) || registeredPagePluginIds.has(plugin.manifest.id))
  );
}
