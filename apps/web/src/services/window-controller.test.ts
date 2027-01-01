import { checkOperationAvailability } from "./operation-availability";
import { expect, test } from "bun:test";
import {
  AppError,
  normalizeHostWindowRequest,
  type HostWindowObservation,
  type HostWindowRequest,
  type HostWindowState,
} from "@read-aware/core";
import { HostWindowService, type WindowAdapter } from "./window-controller";
import { actorCause, causalActor, eventCause } from "../platform/domain-actor";
import { hostWindow } from "./window";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function fixture() {
  const state: HostWindowState = { minimized: false, maximized: false, fullscreen: false, focused: true };
  const calls: HostWindowRequest[] = [],
    errors: unknown[] = [];
  const viewport = { width: 800, height: 600 };
  let changed = () => {},
    stops = 0;
  const adapter: WindowAdapter = {
    supported: () => true,
    read: async () => ({ ...state, viewport: { ...viewport } }),
    apply: async (request) => {
      calls.push(request);
      if (request.action === "fullscreen") state.fullscreen = request.enabled;
      else if (request.action === "minimize") state.minimized = true;
      else if (request.action === "maximize") {
        state.minimized = false;
        state.maximized = true;
        Object.assign(viewport, { width: 1200, height: 900 });
      } else {
        Object.assign(state, { minimized: false, maximized: false, fullscreen: false });
        Object.assign(viewport, { width: 800, height: 600 });
      }
    },
    watch: async (handler) => {
      changed = handler;
      return () => {
        stops++;
      };
    },
  };
  const service = new HostWindowService(adapter, (error) => errors.push(error));
  return {
    service,
    adapter,
    state,
    viewport,
    calls,
    errors,
    changed: () => changed(),
    get stops() {
      return stops;
    },
  };
}

test("a window request keeps who asked for it on the state it reports, without the viewport", async () => {
  const source = causalActor("agent");
  const receipt = await fixture().service.control({ action: "maximize" }, undefined, source);
  expect(eventCause(receipt.snapshot)).toBe(actorCause(source));
  expect(receipt.snapshot).not.toHaveProperty("viewport");
});

test("where there is no window to control, nothing about it is guessed", async () => {
  expect(await hostWindow.snapshot()).toMatchObject({ supported: false });
  expect(
    await checkOperationAvailability({ operation: "window.control", request: { action: "maximize" } }),
  ).toMatchObject({ operation: "window.control", state: "unavailable", remoteChecked: false });
  await expect(hostWindow.control({ action: "maximize" })).rejects.toMatchObject({ code: "platform/desktop-only" });
});

test("window intents are bounded, typed, ordered and return observed state rather than a paint claim", async () => {
  const f = fixture();
  for (const bad of [
    null,
    {},
    { action: "close" },
    { action: "fullscreen" },
    { action: "fullscreen", enabled: 1 },
    { action: "minimize", label: "other" },
    { action: "maximize", x: 0 },
  ]) {
    expect(() => normalizeHostWindowRequest(bad as HostWindowRequest)).toThrow();
  }
  const first = await f.service.snapshot();
  expect(await f.service.snapshot()).toEqual(first);
  const request: HostWindowRequest = { action: "fullscreen", enabled: true };
  const a = f.service.control(request),
    b = f.service.control({ action: "restore" });
  request.enabled = false;
  expect(await a).toMatchObject({ status: "requested", snapshot: { fullscreen: true } });
  expect(await b).toMatchObject({
    status: "requested",
    snapshot: { fullscreen: false, minimized: false, maximized: false },
  });
  expect(f.calls).toEqual([{ action: "fullscreen", enabled: true }, { action: "restore" }]);
  const copy = await f.service.snapshot();
  copy.revision = -1;
  expect((await f.service.snapshot()).revision).toBeGreaterThan(0);
});

test("queued cancellation prevents dispatch, native failures do not poison later intents, and pending requests are capped", async () => {
  const f = fixture(),
    held = Promise.withResolvers<void>();
  const apply = f.adapter.apply;
  f.adapter.apply = async (request) => {
    await held.promise;
    return apply(request);
  };
  const first = f.service.control({ action: "minimize" });
  const abort = new AbortController();
  const cancelled = f.service.control({ action: "maximize" }, abort.signal).catch((error) => error);
  abort.abort(new AppError("plugin/cancelled", "Retired"));
  const rest = Array.from({ length: 30 }, () => f.service.control({ action: "restore" }));
  await expect(f.service.control({ action: "maximize" })).rejects.toMatchObject({ code: "ui/unavailable" });
  expect(await f.service.conditions({ action: "restore" })).toContainEqual({
    kind: "capacity",
    state: "unavailable",
    reason: "window-queue-full",
    errorCode: "ui/unavailable",
  });
  held.resolve();
  await first;
  await Promise.all(rest);
  expect(await cancelled).toMatchObject({ code: "plugin/cancelled" });
  expect(f.calls.some((request) => request.action === "maximize")).toBe(false);
  f.adapter.apply = async () => {
    throw new AppError("ipc/unknown", "OS refused");
  };
  await expect(f.service.control({ action: "maximize" })).rejects.toMatchObject({ code: "ipc/unknown" });
  f.adapter.apply = apply;
  expect(await f.service.control({ action: "maximize" })).toMatchObject({ snapshot: { maximized: true } });
});

test("observation coalesces slow callbacks, reports read failures and removes the last native watcher", async () => {
  const f = fixture(),
    values: HostWindowObservation[] = [],
    held = Promise.withResolvers<void>();
  const origin = causalActor("plugin:window-observer");
  const stop = f.service.observe(async (value) => {
    values.push(value);
    if (values.length === 1) await held.promise;
  }, origin);
  await tick();
  expect(eventCause(values[0]!)).toBe(actorCause(origin));
  f.state.maximized = true;
  for (let i = 0; i < 20; i++) f.changed();
  await tick();
  expect(values).toHaveLength(1);
  held.resolve();
  await tick();
  expect(values.at(-1)).toMatchObject({ status: "ready", snapshot: { maximized: true } });
  f.adapter.read = async () => {
    throw new AppError("ipc/unknown", "private native details");
  };
  f.changed();
  await tick();
  expect(values.at(-1)).toEqual({ status: "error", code: "ipc/unknown" });
  expect(eventCause(values.at(-1)!)).toBeDefined();
  f.adapter.read = async () => ({ ...f.state });
  f.changed();
  await tick();
  expect(values.at(-1)?.status).toBe("ready");
  stop();
  stop();
  expect(f.stops).toBe(1);
  const count = values.length;
  f.changed();
  await tick();
  expect(values).toHaveLength(count);
});

test("late watcher setup and late cancelled reads cannot retain listeners or publish a snapshot", async () => {
  const f = fixture(),
    watch = Promise.withResolvers<() => void>();
  let cleaned = 0,
    deliveries = 0;
  f.adapter.watch = () => watch.promise;
  const stop = f.service.observe(() => {
    deliveries++;
  });
  stop();
  watch.resolve(() => {
    cleaned++;
  });
  await tick();
  expect(cleaned).toBe(1);
  expect(deliveries).toBe(0);
  const read = Promise.withResolvers<HostWindowState>(),
    abort = new AbortController();
  f.adapter.read = () => read.promise;
  const pending = f.service.snapshot(abort.signal).catch((error) => error);
  await tick();
  abort.abort(new AppError("plugin/cancelled", "Retired"));
  read.resolve(f.state);
  expect(await pending).toMatchObject({ code: "plugin/cancelled" });
});

test("desktop window capabilities grant the bounded native operations only to main", async () => {
  const root = new URL("../../../desktop/src-tauri/", import.meta.url);
  const capability = await Bun.file(new URL("capabilities/desktop.json", root)).json();
  for (const name of [
    "minimize",
    "maximize",
    "unmaximize",
    "unminimize",
    "set-fullscreen",
    "is-minimized",
    "is-maximized",
    "is-fullscreen",
    "is-focused",
  ])
    expect(capability.permissions).toContain("core:window:allow-" + name);
  expect(capability.windows).toEqual(["main"]);
});

test("window prerequisites are read-only and reflect unsupported, unknown and target-state conditions", async () => {
  const f = fixture();
  expect(await f.service.conditions({ action: "restore" })).toContainEqual({
    kind: "input",
    state: "satisfied",
    reason: "window-already-in-requested-state",
  });
  expect(await f.service.conditions({ action: "maximize" })).toContainEqual({
    kind: "input",
    state: "satisfied",
    reason: "window-change-required",
  });
  expect(f.calls).toHaveLength(0);
  f.adapter.read = async () => {
    throw Error("private native failure");
  };
  expect(await f.service.conditions({ action: "maximize" })).toContainEqual({
    kind: "object",
    state: "unknown",
    reason: "window-state-read-failed",
    errorCode: "ui/unavailable",
  });
  f.adapter.supported = () => false;
  expect(await f.service.conditions({ action: "maximize" })).toContainEqual({
    kind: "provider",
    state: "unavailable",
    reason: "desktop-window-unsupported",
    errorCode: "platform/desktop-only",
  });
  await expect(f.service.control({ action: "maximize" })).rejects.toMatchObject({ code: "platform/desktop-only" });
  const aborted = new AbortController();
  aborted.abort();
  await expect(f.service.conditions({ action: "restore" }, aborted.signal)).rejects.toBeDefined();
  expect(f.calls).toHaveLength(0);
});
