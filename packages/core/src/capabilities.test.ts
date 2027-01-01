import { describe, expect, test } from "bun:test";
import {
  BUILTIN_ONLY_PERMISSIONS,
  PLUGIN_PERMISSIONS,
  HOST_CAPABILITY_CATALOG,
  isBuiltinOnlyPermission,
  canUseContribution,
  canUseHostService,
  permissionForContribution,
  permissionForHostService,
} from "./capabilities";

describe("plugin capability catalog", () => {
  test("derives one manifest vocabulary from domains, contributions, and services", () => {
    expect(PLUGIN_PERMISSIONS).toEqual([
      "library:read",
      "library:write",
      "reading:read",
      "reading:write",
      "annotations:read",
      "annotations:write",
      "conversations:read",
      "conversations:write",
      "memory:read",
      "memory:write",
      "reminders:read",
      "reminders:write",
      "reader:modes",
      "reader:page",
      "agent:tools",
      "agent:context",
      "agent:retrieval",
      "agent:memory",
      "ui:themes",
      "sync:transport",
      "library:metadata",
      "service:diagnostics",
      "service:sync",
      "service:network",
      "service:llm",
      "service:clipboard",
      "service:notifications",
      "service:folders",
      "reminders:manage",
      "ui:drawings",
    ]);
  });

  test("keeps permission-free and consented capabilities explicit", () => {
    expect(permissionForContribution("commands")).toBeNull();
    expect(permissionForContribution("readerModes")).toBe("reader:modes");
    expect(permissionForContribution("agentContextProviders")).toBe("agent:context");
    expect(permissionForHostService("storage")).toBeNull();
    expect(permissionForHostService("network")).toBe("service:network");
    expect(permissionForHostService("reminderDelivery")).toBe("reminders:manage");
  });

  test("uses the catalogs for runtime capability gates", () => {
    const permissions = new Set(["agent:tools", "agent:retrieval", "service:network"]);

    expect(canUseContribution("commands", permissions)).toBe(true);
    expect(canUseContribution("agentTools", permissions)).toBe(true);
    expect(canUseContribution("agentRetrievalProviders", permissions)).toBe(true);
    expect(canUseContribution("memoryCandidateProviders", permissions)).toBe(false);
    expect(canUseContribution("readerModes", permissions)).toBe(false);
    expect(canUseHostService("storage", permissions)).toBe(true);
    expect(canUseHostService("network", permissions)).toBe(true);
    expect(canUseHostService("llm", permissions)).toBe(false);
    expect(canUseHostService("reminderDelivery", permissions)).toBe(false);
    expect(canUseHostService("reminderDelivery", new Set(["reminders:manage"]))).toBe(true);
  });

  test("reserves privileged permissions for built-in plugins", () => {
    expect(BUILTIN_ONLY_PERMISSIONS).toEqual(["reader:modes", "reminders:manage"]);
    for (const permission of BUILTIN_ONLY_PERMISSIONS) expect(PLUGIN_PERMISSIONS).toContain(permission);
    expect(isBuiltinOnlyPermission("reminders:manage")).toBe(true);
    expect(isBuiltinOnlyPermission("reminders:write")).toBe(false);
  });

  test("versions every independently negotiable capability", () => {
    for (const family of Object.values(HOST_CAPABILITY_CATALOG)) {
      for (const capability of Object.values(family)) {
        expect(capability.version).toMatch(/^\d+\.\d+\.\d+$/);
      }
    }
  });
});
