import { actorCause, causalActor, eventCause, type DomainActor } from "../platform/domain-actor";
import { expect, test } from "bun:test";
import {
  HOST_MAINTENANCE_SURFACES,
  type HostMaintenanceSnapshot,
  type WorkspaceSettingsSection,
} from "@read-aware/core";
import { HostMaintenanceService } from "./maintenance-controller";

function fixture() {
  const state: HostMaintenanceSnapshot = {
    phase: "idle",
    supported: true,
    channel: "stable",
    checkedChannel: null,
    currentVersion: "1.0",
    availableVersion: null,
    progress: null,
    errorStage: null,
  };
  const adapter = {
    snapshot: () => ({ ...state }),
    check: async () => ({ ...state }),
    navigate: async (_section: WorkspaceSettingsSection, _signal?: AbortSignal, _origin?: DomainActor) => {},
  };
  const service = new HostMaintenanceService(adapter);
  return {
    state,
    adapter,
    service,
  };
}

test("maintenance opens only mounted host controls after navigation; no export, send or install authority", async () => {
  const f = fixture(),
    calls: string[] = [];
  await expect(f.service.openSettings("diagnostics")).rejects.toMatchObject({ code: "ui/unavailable" });
  const old = f.service.bindSurface("diagnostics", () => {
    calls.push("old");
  });
  const source = causalActor("plugin:maintenance");
  const off = f.service.bindSurface("diagnostics", (origin) => {
    expect(actorCause(origin)).toEqual(actorCause(source));
    calls.push("diagnostics");
  });
  old();
  f.adapter.navigate = async (_section, _signal, origin) => {
    expect(actorCause(origin)).toEqual(actorCause(source));
    calls.push("navigate");
  };
  const receipt = await f.service.openSettings("diagnostics", undefined, source);
  expect(receipt).toEqual({ status: "opened", surface: "diagnostics" });
  expect(eventCause(receipt)).toEqual(actorCause(source));
  expect(calls).toEqual(["navigate", "diagnostics"]);
  await expect(f.service.openSettings("send" as never)).rejects.toMatchObject({ code: "ui/invalid-target" });
  const abort = new AbortController();
  f.adapter.navigate = async () => {
    abort.abort();
  };
  await expect(f.service.openSettings("diagnostics", abort.signal)).rejects.toThrow();
  expect(calls).toHaveLength(2);
  off();
});

test("all management intents route to their real section and reveal only the registered entry", async () => {
  const f = fixture(),
    calls: unknown[] = [],
    signal = new AbortController().signal;
  f.adapter.navigate = async (section, received) => {
    calls.push([section, received]);
  };
  const expected = ["about", "about", "plugins", "dataSync", "dataSync", "dataSync", "ai", "dataSync"];
  for (const [index, surface] of HOST_MAINTENANCE_SURFACES.entries()) {
    const off = f.service.bindSurface(surface, () => {
      calls.push(surface);
    });
    expect(await f.service.openSettings(surface, signal)).toEqual({ status: "opened", surface });
    expect(calls.splice(0)).toEqual([[expected[index], signal], surface]);
    off();
    await expect(f.service.openSettings(surface, signal)).rejects.toMatchObject({ code: "ui/unavailable" });
    calls.length = 0;
  }
  await expect(f.service.openSettings("delete-data", AbortSignal.abort())).rejects.toBeDefined();
  expect(calls).toEqual([]);
});

test("a control this device leaves out is refused before navigating, with its own code", async () => {
  const f = fixture(),
    calls: unknown[] = [];
  f.adapter.navigate = async (section) => {
    calls.push(section);
  };
  const service = new HostMaintenanceService({
    ...f.adapter,
    unavailable: (surface) => (surface === "data-location" ? "platform/desktop-only" : null),
  });
  const offLocation = service.bindSurface("data-location", () => calls.push("data-location"));
  const offDiagnostics = service.bindSurface("diagnostics", () => calls.push("diagnostics"));
  await expect(service.openSettings("data-location")).rejects.toMatchObject({
    code: "platform/desktop-only",
    retryable: false,
  });
  expect(calls).toEqual([]);
  expect(await service.openSettings("diagnostics")).toEqual({ status: "opened", surface: "diagnostics" });
  expect(calls).toEqual(["about", "diagnostics"]);
  offLocation();
  offDiagnostics();
});
