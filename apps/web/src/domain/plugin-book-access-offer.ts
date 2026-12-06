/**
 * Whether a plugin's book grant (docs/plugins/plugin-system.md, "Book Object
 * Access") is a choice worth offering the user.
 *
 * The host enforces the grant on every activation, but it only narrows what a
 * plugin can do with books when the plugin can reach a book on its own: a
 * domain permission (library, reading, annotations, conversations, memory),
 * Agent contributions that run inside a book scope, or metadata lookups for a
 * library book. Everything else either never sees a book (themes, sync
 * transports, network, clipboard, diagnostics, LLM inference) or only sees what
 * the user hands it in the reader — a reader mode segments the text on screen,
 * a voice provider speaks it, a selection/header/context action runs on the
 * book the user invoked it on. For those plugins the choice has nothing to
 * narrow, so the install consent and plugin settings do not ask for it.
 *
 * Whether a plugin has a settings page (`plugin:<id>`, nested under Settings →
 * Plugins) follows from the same facts, so the rule for the gear on its
 * Plugins row, the settings dialog's page set and workspace navigation
 * targets lives here too.
 */
import type { PluginBookAccess, PluginManifest, PluginPermission } from "@read-aware/plugin-types";

/**
 * The installed-plugin fields these rules read. Structural, so the rule can
 * live below the features that own the installed-plugin record.
 */
export type PluginBookAccessSubject = {
  manifest: Pick<PluginManifest, "id" | "permissions" | "settings">;
  enabled: boolean;
  /** Absent for legacy installs, which hold all books. */
  bookAccess?: PluginBookAccess;
};

/** Exhaustive: a new permission fails to compile until it is classified here. */
const REACHES_BOOKS: Readonly<Record<PluginPermission, boolean>> = {
  "library:read": true,
  "library:write": true,
  "reading:read": true,
  "reading:write": true,
  "annotations:read": true,
  "annotations:write": true,
  "conversations:read": true,
  "conversations:write": true,
  "memory:read": true,
  "memory:write": true,
  "agent:tools": true,
  "agent:context": true,
  "agent:retrieval": true,
  "agent:memory": true,
  "library:metadata": true,
  "reader:modes": false,
  "ui:themes": false,
  "sync:transport": false,
  "service:diagnostics": false,
  "service:sync": false,
  "service:network": false,
  "service:llm": false,
  "service:clipboard": false,
};

/** Whether these permissions let a plugin reach a book the grant could narrow. */
export function pluginBookAccessApplies(permissions: readonly PluginPermission[] | undefined): boolean {
  return (permissions ?? []).some((permission) => REACHES_BOOKS[permission] === true);
}

/** The grant the host enforces for an installed plugin; legacy installs hold all books. */
export function installedPluginBookAccess(plugin: PluginBookAccessSubject): PluginBookAccess {
  return plugin.bookAccess ?? { mode: "all" };
}

/**
 * Whether settings show the plugin's book access. Besides plugins the grant
 * applies to, a plugin that already holds a narrowed grant (chosen before its
 * permissions made the choice moot) keeps the control, so an active
 * restriction is never left where the user cannot see or lift it.
 */
export function showsPluginBookAccess(plugin: PluginBookAccessSubject): boolean {
  return pluginBookAccessApplies(plugin.manifest.permissions) || installedPluginBookAccess(plugin).mode !== "all";
}

/**
 * The plugin's own settings — its declared form or a page it registered —
 * exist only while it is enabled. Book access is the host's and is edited
 * whether or not the plugin runs, so it keeps the page present on its own,
 * including while a grant change restarts the plugin.
 */
export function hasPluginSettingsPage(
  plugin: PluginBookAccessSubject,
  registeredPagePluginIds: ReadonlySet<string>,
): boolean {
  return hasPluginOwnSettings(plugin, registeredPagePluginIds) || showsPluginBookAccess(plugin);
}

/** Whether the page shows settings the plugin itself provides. */
export function hasPluginOwnSettings(
  plugin: PluginBookAccessSubject,
  registeredPagePluginIds: ReadonlySet<string>,
): boolean {
  return (
    plugin.enabled && (Boolean(plugin.manifest.settings?.length) || registeredPagePluginIds.has(plugin.manifest.id))
  );
}
