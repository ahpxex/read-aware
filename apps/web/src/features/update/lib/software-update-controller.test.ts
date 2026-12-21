import { actorCause, causalActor, eventCause } from "@/platform/domain-actor";
import { expect, test } from "bun:test";
import { AppError } from "@read-aware/core";
import type { SoftwareUpdateState } from "../state/software-update";
import { SoftwareUpdateController } from "./software-update-controller";

function fixture() {
  let state: SoftwareUpdateState = {
    phase: "idle",
    currentVersion: null,
    availableVersion: null,
    progress: null,
    errorStage: null,
    errorCode: null,
    installedVersion: null,
  };
  let channel: "stable" | "beta" = "stable";
  const logs: unknown[] = [];
  const adapter = {
    supported: () => true,
    channel: () => channel,
    read: () => state,
    write: (next: SoftwareUpdateState) => {
      state = next;
    },
    version: async () => "1.0.0",
    check: async (): Promise<{ currentVersion: string; version: string } | null> => ({
      currentVersion: "1.0.0",
      version: "1.1.0",
    }),
    install: async (
      _progress: (value: { phase: "downloading" | "installing"; progress: number | null }) => void,
    ): Promise<"installer-started" | "permission-required" | "restart-required"> => "installer-started",
    restart: async (): Promise<void> => {},
  };
  const controller = new SoftwareUpdateController(adapter, (_message, error) => logs.push(error));
  return {
    controller,
    adapter,
    logs,
    channel: (value: "stable" | "beta") => {
      channel = value;
      controller.channelChanged();
    },
  };
}

test("native and external checks share one flight; cancelled caller does not cancel the shared result", async () => {
  const f = fixture(),
    release = Promise.withResolvers<{ currentVersion: string; version: string }>();
  let checks = 0;
  f.adapter.check = () => {
    checks++;
    return release.promise;
  };
  const abort = new AbortController();
  const origin = causalActor("plugin:update");
  const a = f.controller.checkForUpdates(abort.signal, origin),
    b = f.controller.checkForUpdates();
  expect(f.controller.checkConditions()).toContainEqual(
    expect.objectContaining({ reason: "update-check-shared", state: "satisfied" }),
  );
  await Bun.sleep(0);
  expect(checks).toBe(1);
  expect(f.controller.snapshot().phase).toBe("checking");
  const cancelled = a.then(
    () => null,
    (error) => error,
  );
  abort.abort();
  release.resolve({ currentVersion: "1.0.0", version: "1.1.0" });
  expect(await cancelled).toBeInstanceOf(Error);
  expect(await b).toMatchObject({ phase: "available", checkedChannel: "stable", availableVersion: "1.1.0" });
  expect(eventCause(f.controller.snapshot())).toEqual(actorCause(origin));
  const before = checks;
  await expect(f.controller.checkForUpdates(abort.signal)).rejects.toThrow();
  expect(checks).toBe(before);
});

test("failed checks reject with safe codes, recover, and unsupported never means up to date", async () => {
  const f = fixture();
  f.adapter.check = async () => {
    throw Error("secret endpoint detail");
  };
  await expect(f.controller.checkForUpdates()).rejects.toMatchObject({
    code: "ipc/unknown",
    message: "Software update check failed",
  });
  expect(f.controller.snapshot()).toMatchObject({
    phase: "error",
    errorStage: "check",
    availableVersion: null,
    checkedChannel: null,
  });
  expect(f.logs).toHaveLength(1);
  f.adapter.check = async () => null;
  expect((await f.controller.checkForUpdates()).phase).toBe("up-to-date");
  await f.controller.loadCurrentVersion();
  expect(f.controller.snapshot().currentVersion).toBe("1.0.0");
  f.adapter.supported = () => false;
  // Unsupported is permanent for this installation, not a transient "not ready".
  await expect(f.controller.checkForUpdates()).rejects.toMatchObject({ code: "update/unavailable" });
  await expect(f.controller.installUpdate()).rejects.toMatchObject({ code: "update/unavailable" });
});

test("channel changes invalidate candidates and reject stale checks even after changing back", async () => {
  const f = fixture();
  await f.controller.checkForUpdates();
  f.channel("beta");
  expect(f.controller.snapshot()).toMatchObject({ phase: "idle", availableVersion: null, checkedChannel: null });
  await expect(f.controller.installUpdate()).rejects.toMatchObject({ code: "update/not-ready" });
  const release = Promise.withResolvers<null>();
  f.adapter.check = () => release.promise;
  const pending = f.controller.checkForUpdates();
  const rejected = pending.then(
    () => null,
    (error) => error,
  );
  f.channel("stable");
  f.channel("beta");
  release.resolve(null);
  expect(await rejected).toMatchObject({ code: "ui/superseded" });
  // Nothing failed: the selected channel is simply not checked yet.
  expect(f.controller.snapshot()).toMatchObject({ phase: "idle", availableVersion: null, errorStage: null });
  expect(f.logs).toHaveLength(0);
});

test("checks cannot replace the candidate during installation; repeated install shares the host flight", async () => {
  const f = fixture();
  await f.controller.checkForUpdates();
  let installs = 0;
  const release = Promise.withResolvers<"installer-started">();
  f.adapter.install = (progress) => {
    installs++;
    progress({ phase: "downloading", progress: 42 });
    return release.promise;
  };
  const a = f.controller.installUpdate(),
    b = f.controller.installUpdate();
  await Bun.sleep(0);
  expect(f.controller.checkConditions()).toContainEqual(
    expect.objectContaining({ reason: "update-installation-active", state: "unavailable" }),
  );
  expect(installs).toBe(1);
  expect(f.controller.snapshot().progress).toBe(42);
  await expect(f.controller.checkForUpdates()).rejects.toMatchObject({ code: "ui/unavailable" });
  release.resolve("installer-started");
  await a;
  await b;
  expect(f.controller.snapshot().phase).toBe("installer-open");
});

test("a failed check or install keeps why it failed until the next attempt starts", async () => {
  const f = fixture();
  f.adapter.check = async () => {
    throw new AppError("update/network", "dns error");
  };
  await expect(f.controller.checkForUpdates()).rejects.toThrow();
  expect(f.adapter.read()).toMatchObject({ phase: "error", errorStage: "check", errorCode: "update/network" });

  f.adapter.check = async () => ({ currentVersion: "1.0.0", version: "1.1.0" });
  await f.controller.checkForUpdates();
  expect(f.adapter.read()).toMatchObject({ phase: "available", errorStage: null, errorCode: null });

  f.adapter.install = async () => {
    throw new AppError("update/invalid-release", "signature mismatch");
  };
  await f.controller.installUpdate();
  expect(f.adapter.read()).toMatchObject({
    phase: "error",
    errorStage: "install",
    errorCode: "update/invalid-release",
  });
});

/** A desktop install that replaced the app with 1.1.0 and whose restart the system refused. */
async function installedWithRefusedRestart() {
  const f = fixture();
  let restarts = 0;
  f.adapter.install = async () => "restart-required";
  f.adapter.restart = async () => {
    restarts++;
    throw new AppError("update/restart-failed", "relaunch refused");
  };
  await f.controller.checkForUpdates();
  await f.controller.installUpdate();
  return { ...f, restarts: () => restarts };
}

test("a desktop install restarts into the update; a refused restart keeps it installed, not failed", async () => {
  const f = await installedWithRefusedRestart();
  expect(f.restarts()).toBe(1);
  expect(f.adapter.read()).toMatchObject({
    phase: "restart-required",
    availableVersion: "1.1.0",
    installedVersion: "1.1.0",
    errorStage: "restart",
    errorCode: "update/restart-failed",
  });
  expect(f.logs).toHaveLength(1);

  // Restarting again tries the restart alone, clearing the last failure while it runs.
  const restart = Promise.withResolvers<void>();
  f.adapter.restart = () => restart.promise;
  const again = f.controller.restartToFinishUpdate();
  await Bun.sleep(0);
  expect(f.adapter.read()).toMatchObject({ phase: "restart-required", errorStage: null, errorCode: null });
  expect(f.controller.checkConditions()).toContainEqual(
    expect.objectContaining({ reason: "update-restart-active", state: "unavailable" }),
  );
  restart.resolve();
  await again;
  expect(f.adapter.read()).toMatchObject({ phase: "restart-required", installedVersion: "1.1.0", errorStage: null });
});

test("a restart failure without a code of its own still reads as a failed restart", async () => {
  const f = fixture();
  f.adapter.install = async () => "restart-required";
  f.adapter.restart = async () => {
    throw Error("os error 13");
  };
  await f.controller.checkForUpdates();
  await f.controller.installUpdate();
  expect(f.adapter.read()).toMatchObject({ phase: "restart-required", errorCode: "update/restart-failed" });
});

test("a check while an installed update waits for its restart never offers that update again", async () => {
  const f = await installedWithRefusedRestart();
  let installs = 0;
  f.adapter.install = async () => {
    installs++;
    return "restart-required";
  };

  // The feed still offers the installed release, since the running app is older.
  await f.controller.checkForUpdates();
  expect(f.adapter.read()).toMatchObject({ phase: "restart-required", availableVersion: "1.1.0", errorStage: null });
  await expect(f.controller.installUpdate()).rejects.toMatchObject({ code: "update/not-ready" });
  expect(installs).toBe(0);

  // A failed check does not undo the install either.
  f.adapter.check = async () => {
    throw new AppError("update/network", "dns error");
  };
  await expect(f.controller.checkForUpdates()).rejects.toMatchObject({ code: "update/network" });
  expect(f.adapter.read()).toMatchObject({
    phase: "restart-required",
    availableVersion: "1.1.0",
    errorStage: "check",
    errorCode: "update/network",
  });

  // A newer release than the installed one is offered; leaving its channel goes back to the restart.
  f.adapter.check = async () => ({ currentVersion: "1.0.0", version: "1.2.0" });
  await f.controller.checkForUpdates();
  expect(f.adapter.read()).toMatchObject({ phase: "available", availableVersion: "1.2.0", installedVersion: "1.1.0" });
  f.channel("beta");
  expect(f.adapter.read()).toMatchObject({ phase: "restart-required", availableVersion: "1.1.0" });
  f.channel("stable");
  expect(f.adapter.read()).toMatchObject({ phase: "restart-required", availableVersion: "1.1.0" });
});

test("restarting needs an installed update waiting for it", async () => {
  const f = fixture();
  await expect(f.controller.restartToFinishUpdate()).rejects.toMatchObject({ code: "update/not-ready" });
  await f.controller.checkForUpdates();
  await expect(f.controller.restartToFinishUpdate()).rejects.toMatchObject({ code: "update/not-ready" });
});
