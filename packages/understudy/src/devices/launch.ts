/**
 * Launches an app on a simulator or an emulator and connects to its
 * Understudy endpoint, as `launch` does for an isolated desktop instance.
 * The app is a debug build with the plugin, installed by the caller; its data
 * is the device's, so a test that needs a fresh start reinstalls the app or
 * clears its data on its own device first.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { App, type ReadyCheck } from "../app";
import { Endpoint } from "../endpoint";
import { parseSession, type SessionInfo } from "../session";
import type { AndroidEmulator } from "./android";
import type { IosSimulator } from "./ios";

export interface DeviceApp extends App {
  /** Ends the app and starts it again with the same data. Resolves to the new instance once it is ready. */
  restart(): Promise<DeviceApp>;
}

interface DeviceLaunchCommon {
  ready?: ReadyCheck;
  /** Startup deadline in milliseconds. */
  timeout?: number;
}

export interface SimulatorLaunchOptions extends DeviceLaunchCommon {
  simulator: IosSimulator;
  bundleId: string;
  /** Environment variables of the app's process. */
  env?: Record<string, string>;
  /** Arguments of the app's process, e.g. `-AppleLanguages (en)` to start it in English. */
  args?: string[];
}

export interface EmulatorLaunchOptions extends DeviceLaunchCommon {
  emulator: AndroidEmulator;
  packageName: string;
  /** The activity to start, e.g. `.MainActivity`. */
  activity: string;
  /** Ports on this computer the app reaches at its own `localhost`, such as a dev server's. */
  reverse?: number[];
}

const STARTUP_TIMEOUT_MS = 90_000;
/** Where the plugin publishes the session inside an Android app's data directory (`app_cache_dir`). */
const ANDROID_SESSION = "cache/understudy-session.json";

async function poll<T>(what: string, deadline: number, read: () => Promise<T | undefined>): Promise<T> {
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(100);
  }
}

/** Connects to a started app, waits until it is ready and gives it a lifecycle. */
async function connect(
  session: SessionInfo,
  options: DeviceLaunchCommon,
  deadline: number,
  device: {
    describe: string;
    stop: () => Promise<void>;
    restart: () => Promise<DeviceApp>;
    screenshot: (format: "png" | "jpeg") => Promise<Uint8Array>;
  },
): Promise<DeviceApp> {
  const endpoint = new Endpoint(session);
  let current = true;
  const end = async (reason: string) => {
    if (!current) return false;
    current = false;
    endpoint.retire(reason);
    await device.stop();
    return true;
  };
  const app = new App(endpoint, {
    ready: options.ready,
    screenshot: device.screenshot,
    close: async () => {
      await end(`The app on ${device.describe} was closed`);
    },
  }) as DeviceApp;
  Object.defineProperty(app, "restart", {
    value: async (): Promise<DeviceApp> => {
      if (!(await end(`The app on ${device.describe} was restarted: drive the instance that restart() returned`))) {
        throw new Error("This instance was already closed or restarted");
      }
      return device.restart();
    },
  });
  await endpoint.info();
  await app.waitUntilReady(Math.max(1, deadline - Date.now()));
  return app;
}

/** Starts the app on the simulator and connects to it. */
export async function launchOnSimulator(options: SimulatorLaunchOptions): Promise<DeviceApp> {
  const { simulator, bundleId } = options;
  const deadline = Date.now() + (options.timeout ?? STARTUP_TIMEOUT_MS);
  // Inside the app's own container, where a simulated app may write.
  const sessionFile = join(await simulator.dataContainer(bundleId), "tmp", "understudy-session.json");
  rmSync(sessionFile, { force: true });
  await simulator.launch(bundleId, {
    env: { ...options.env, UNDERSTUDY_SESSION: sessionFile },
    args: options.args,
  });
  const session = await poll("the app's Understudy session", deadline, async () =>
    existsSync(sessionFile) ? parseSession(readFileSync(sessionFile, "utf8"), sessionFile) : undefined,
  );
  return connect(session, options, deadline, {
    describe: simulator.name,
    stop: () => simulator.terminate(bundleId),
    restart: () => launchOnSimulator(options),
    screenshot: (format) => simulator.screenshot(format),
  });
}

/** Starts the app on the emulator and connects to it through a forwarded port. */
export async function launchOnEmulator(options: EmulatorLaunchOptions): Promise<DeviceApp> {
  const { emulator, packageName } = options;
  const deadline = Date.now() + (options.timeout ?? STARTUP_TIMEOUT_MS);
  await emulator.forceStop(packageName);
  await emulator.runAs(packageName, "rm", "-f", ANDROID_SESSION);
  for (const port of options.reverse ?? []) await emulator.reverse(port);
  await emulator.launch(packageName, options.activity);
  const session = await poll("the app's Understudy session", deadline, async () => {
    const text = await emulator.runAs(packageName, "cat", ANDROID_SESSION).catch(() => "");
    return text.trim() ? parseSession(text, `${emulator.serial}:${ANDROID_SESSION}`) : undefined;
  });
  // The endpoint accepts requests addressed to its own port only, so the
  // forward keeps the number.
  await emulator.forward(session.port);
  return connect(session, options, deadline, {
    describe: emulator.serial,
    stop: async () => {
      await emulator.forceStop(packageName);
      await emulator.removeForward(session.port);
    },
    restart: () => launchOnEmulator(options),
    screenshot: (format) => emulator.screenshot(format),
  });
}
