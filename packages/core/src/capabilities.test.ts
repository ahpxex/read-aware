import { describe, expect, test } from "bun:test";
import {
  PLUGIN_PERMISSIONS,
  HOST_CAPABILITY_CATALOG,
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
    ]);
  });

  test("keeps permission-free and consented capabilities explicit", () => {
    expect(permissionForContribution("commands")).toBeNull();
    expect(permissionForContribution("readerModes")).toBe("reader:modes");
    expect(permissionForContribution("agentContextProviders")).toBe("agent:context");
    expect(permissionForHostService("storage")).toBeNull();
    expect(permissionForHostService("network")).toBe("service:network");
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
  });

  test("versions every independently negotiable capability", () => {
    for (const family of Object.values(HOST_CAPABILITY_CATALOG)) {
      for (const capability of Object.values(family)) {
        expect(capability.version).toMatch(/^\d+\.\d+\.\d+$/);
      }
    }
  });
});
