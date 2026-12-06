import { expect, test } from "bun:test";
import { pluginBookAccessApplies, showsPluginBookAccess } from "./plugin-book-access";
import { hasPluginOwnSettings, hasPluginSettingsPage } from "./plugin-settings-page";
import type { InstalledPlugin, PluginPermission } from "./plugin-types";

function plugin(permissions: PluginPermission[], patch: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    manifest: { id: "example", name: "Example", version: "1.0.0", schemaVersion: 1, requires: {}, permissions },
    enabled: true,
    bookAccess: { mode: "all" },
    bookAccessSource: "user",
    ...patch,
  };
}

test("book access applies to plugins that can reach a book on their own", () => {
  expect(pluginBookAccessApplies(["library:read"])).toBe(true);
  expect(pluginBookAccessApplies(["service:network", "agent:tools"])).toBe(true);
  expect(pluginBookAccessApplies(["library:metadata", "service:network"])).toBe(true);
  expect(pluginBookAccessApplies(["memory:read"])).toBe(true);
});

test("book access does not apply to plugins that only get what the user hands them", () => {
  expect(pluginBookAccessApplies(undefined)).toBe(false);
  expect(pluginBookAccessApplies([])).toBe(false);
  expect(pluginBookAccessApplies(["ui:themes"])).toBe(false);
  expect(pluginBookAccessApplies(["reader:modes"])).toBe(false);
  expect(pluginBookAccessApplies(["service:network", "sync:transport"])).toBe(false);
});

test("a narrowed grant stays visible even when the plugin's permissions make it moot", () => {
  expect(showsPluginBookAccess(plugin(["ui:themes"]))).toBe(false);
  expect(showsPluginBookAccess(plugin(["ui:themes"], { bookAccess: { mode: "current" } }))).toBe(true);
  expect(showsPluginBookAccess(plugin(["ui:themes"], { bookAccess: undefined }))).toBe(false);
});

test("a settings page exists for the plugin's own settings while enabled, and for book access always", () => {
  const none = new Set<string>();
  const withForm = plugin(["ui:themes"], {
    manifest: {
      ...plugin([]).manifest,
      permissions: ["ui:themes"],
      settings: [{ kind: "toggle", id: "on", label: "On" }],
    },
  });
  expect(hasPluginSettingsPage(withForm, none)).toBe(true);
  expect(hasPluginSettingsPage({ ...withForm, enabled: false }, none)).toBe(false);

  expect(hasPluginSettingsPage(plugin(["ui:themes"]), new Set(["example"]))).toBe(true);
  expect(hasPluginSettingsPage(plugin(["ui:themes"]), none)).toBe(false);

  const reader = plugin(["library:read"], { enabled: false });
  expect(hasPluginOwnSettings(reader, new Set(["example"]))).toBe(false);
  expect(hasPluginSettingsPage(reader, none)).toBe(true);
});
