import { expect, test } from "bun:test";
import type { PluginPermission } from "@read-aware/plugin-types";
import {
  type PluginBookAccessSubject,
  pluginBookAccessApplies,
  showsPluginBookAccess,
} from "./plugin-book-access-offer";

function plugin(
  permissions: PluginPermission[],
  patch: Partial<PluginBookAccessSubject> = {},
): PluginBookAccessSubject {
  return {
    manifest: { permissions },
    bookAccess: { mode: "all" },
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
