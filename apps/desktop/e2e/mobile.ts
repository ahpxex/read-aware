/**
 * ReadAware's harness for phones: the app built for the iOS simulator and the
 * Android emulator, each run on a device of its own that the harness creates
 * on first use ("ReadAware E2E" and the AVD ReadAware_E2E), so tests never
 * touch a simulator, an emulator or a phone someone develops on.
 *
 * A mobile build has the app's real identity (the projects under
 * src-tauri/gen are generated for it), so a test gets its fresh profile by
 * reinstalling the app or clearing its data on that dedicated device, not
 * from an isolated launch. The builds embed the frontend: no dev server.
 *
 * `understudy.ios.config.ts` and `understudy.android.config.ts` hand these to
 * the runner; test files launch through `launchReadAwareOnIos` and
 * `launchReadAwareOnAndroid`. Run one platform at a time: both builds write
 * the same frontend bundle.
 */
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type AndroidEmulatorOptions,
  AndroidEmulator,
  type DeviceApp,
  IosSimulator,
  type IosSimulatorOptions,
  launchOnEmulator,
  launchOnSimulator,
  PREPARED_ENV,
  type Prepared,
} from "@ahpx/understudy";
import { addConversations } from "./conversations";
import { E2E_RELAY_ORIGIN, frontendMounted, REPO_ROOT, run } from "./readaware";

const DESKTOP = join(REPO_ROOT, "apps/desktop");
const EXE = process.platform === "win32" ? ".exe" : "";
const RA_BINARY = join(REPO_ROOT, "target", "e2e", `ra${EXE}`);

/** The identity both mobile projects are generated for. */
export const MOBILE_IDENTIFIER = (
  JSON.parse(readFileSync(join(DESKTOP, "src-tauri/tauri.conf.json"), "utf8")) as { identifier: string }
).identifier;

export interface MobileLaunchOptions {
  /** Book files imported with `ra import` before the app starts. */
  library?: string[];
  /** The Agent page's conversations before the app starts, by title: the first held just now, each other a day before the last. */
  conversations?: string[];
  /**
   * The sync relay this install talks to, as the device reaches the host's
   * `LocalRelay`: `IOS_RELAY_ORIGIN` or `ANDROID_RELAY_ORIGIN`. A phone build
   * bundles its frontend in production mode, which only follows the relay
   * override a developer sets in the app's settings store, so it is written
   * there before the app starts.
   */
  relay?: string;
  /** Device-local settings (`app_kv`) the app starts with, by key: its language, the reader's typography. */
  settings?: Record<string, unknown>;
  /** The system's language and region on the iOS simulator, as `ja-JP`; English when left out. */
  locale?: string;
  /** Whether the test turns the phone, with `turnIos` or `turnAndroid`. */
  turns?: boolean;
  /**
   * Whether the test types on the iOS simulator's screen keyboard, which stays
   * away while the simulator is connected to the Mac's (see
   * ios/soft-keyboard.m). The Android emulator always shows its own.
   */
  screenKeyboard?: boolean;
  /** Whether the iOS simulator's App Store sells ReadAware's plans (ios/plans.storekit), without App Store Connect. */
  sellsPlans?: boolean;
  /**
   * What starts the app, instead of its icon: another app handing it a book
   * (hand-over.ts). It has to end with ReadAware starting.
   */
  startedBy?: () => Promise<void>;
}

export type Orientation = "portrait" | "landscape";

/** The host's `LocalRelay` from the iOS simulator, which shares the Mac's loopback. */
export const IOS_RELAY_ORIGIN = E2E_RELAY_ORIGIN;

/** The host's loopback on the Android emulator's virtual network. */
export const ANDROID_HOST = "10.0.2.2";

/**
 * The host's `LocalRelay` from the Android emulator: 10.0.2.2 is the host's
 * loopback on the emulator's virtual network, so airplane mode cuts the app
 * off from it (an `adb reverse` tunnel would not).
 */
export const ANDROID_RELAY_ORIGIN = `http://${ANDROID_HOST}:${new URL(E2E_RELAY_ORIGIN).port}`;

/** The app's settings key for the developer relay override (sync-scheduler.ts). */
const RELAY_URL_KEY = "read-aware-sync-relay-url";

/** Builds `ra`, which makes the libraries tests start with. */
async function buildRa(log: (line: string) => void): Promise<void> {
  log("Building `ra` (cargo profile e2e)…");
  await run(["cargo", "build", "--profile", "e2e", "-p", "read-aware-cli"], REPO_ROOT);
}

/** Whether a launch needs a library made before the app starts. */
function seedsLibrary(options: MobileLaunchOptions): boolean {
  return Boolean(options.library?.length || options.conversations?.length || options.relay || options.settings);
}

/**
 * Makes the library a launch starts with in `dataDir`: `ra` creates it and
 * imports the books as the app would, the conversations go into the tables the
 * chat keeps them in, and the settings and the relay override into the
 * device-local settings table (`app_kv`) the app reads them from.
 */
async function makeLibrary(dataDir: string, options: MobileLaunchOptions): Promise<void> {
  await run([RA_BINARY, "--data-dir", dataDir, "init"], REPO_ROOT);
  if (options.library?.length) {
    await run([RA_BINARY, "--data-dir", dataDir, "import", ...options.library.map((file) => resolve(file))], REPO_ROOT);
  }
  const settings = { ...options.settings, ...(options.relay && { [RELAY_URL_KEY]: options.relay }) };
  if (options.conversations?.length || Object.keys(settings).length > 0) {
    const db = new Database(join(dataDir, "read-aware.db"));
    try {
      addConversations(db, options.conversations ?? []);
      for (const [key, value] of Object.entries(settings))
        db.run(
          "INSERT INTO app_kv (key, value_json, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
          [key, JSON.stringify(value), new Date().toISOString()],
        );
    } finally {
      db.close();
    }
  }
}

/** Runs `prepare` unless the runner already did; once per process. */
function prepareOnce(prepare: () => Promise<Prepared>): () => Promise<Prepared> {
  let preparing: Promise<Prepared> | undefined;
  return () => {
    if (process.env[PREPARED_ENV] === "1") return Promise.resolve({});
    preparing ??= prepare();
    return preparing;
  };
}

// iOS simulator

/**
 * The test simulator: an iPhone 17 Pro, or another device type named in
 * READAWARE_E2E_IOS_DEVICE ("iPad Pro 13-inch (M4)"), which gets a simulator
 * of its own beside it.
 */
const IOS_DEVICE_TYPE = process.env.READAWARE_E2E_IOS_DEVICE;
const IOS_DEVICE: IosSimulatorOptions = IOS_DEVICE_TYPE
  ? { name: `ReadAware E2E ${IOS_DEVICE_TYPE}`, deviceType: IOS_DEVICE_TYPE }
  : { name: "ReadAware E2E", deviceType: "iPhone 17 Pro" };
const IOS_APP = join(DESKTOP, "src-tauri/gen/apple/build/arm64-sim/ReadAware.app");

/** Builds the simulator app and `ra`, and boots the test simulator for the run unless it is up already. */
export async function prepareIos(log: (line: string) => void = () => {}): Promise<Prepared> {
  await buildRa(log);
  log("Building ReadAware for the iOS simulator…");
  await run(
    [
      process.execPath,
      "run",
      "tauri",
      "ios",
      "build",
      "--debug",
      "--target",
      "aarch64-sim",
      "--features",
      "understudy",
      "--ci",
    ],
    DESKTOP,
  );
  log(`Booting the simulator "${IOS_DEVICE.name}"…`);
  const simulator = await IosSimulator.ensure(IOS_DEVICE);
  // A simulator someone booted stays up; one booted for the run shuts down after it.
  return (await simulator.boot()) ? { stop: () => simulator.shutdown() } : {};
}

const prepareIosOnce = prepareOnce(prepareIos);

/** Compiles a library of `e2e/ios` that is loaded into the app under test. */
async function buildInjectedLibrary(
  name: "turn" | "soft-keyboard" | "app-store",
  frameworks: string[] = [],
): Promise<string> {
  const library = join(REPO_ROOT, "target", "e2e", `${name}-ios.dylib`);
  await run(
    [
      ...["xcrun", "-sdk", "iphonesimulator", "clang", "-arch", "arm64", "-mios-simulator-version-min=16.0"],
      ...["-fobjc-arc", "-dynamiclib", "-framework", "UIKit", "-framework", "Foundation", ...frameworks],
      ...[join(DESKTOP, `e2e/ios/${name}.m`), "-o", library],
    ],
    REPO_ROOT,
  );
  return library;
}

/** The compiler's arguments for StoreKitTest, which Xcode keeps apart from the system's frameworks. */
async function storeKitTest(): Promise<string[]> {
  const sdk = (await run(["xcrun", "-sdk", "iphonesimulator", "--show-sdk-path"], REPO_ROOT)).trim();
  return ["-F", join(sdk, "Developer/Library/Frameworks"), "-framework", "StoreKitTest"];
}

/**
 * `simulator`, with ReadAware started by `start` instead of simctl. simctl
 * hands an app its environment, which names the file the driver finds it by;
 * an app the system starts gets the simulator's own, so it goes there.
 */
function startedByAnotherApp(simulator: IosSimulator, start: () => Promise<void>): IosSimulator {
  const launchd = (...args: string[]) =>
    run(["xcrun", "simctl", "spawn", simulator.udid, "launchctl", ...args], REPO_ROOT);
  return Object.create(simulator, {
    launch: {
      value: async (_bundleId: string, { env = {} }: { env?: Record<string, string> } = {}) => {
        for (const [name, value] of Object.entries(env)) await launchd("setenv", name, value);
        try {
          await start();
        } finally {
          for (const name of Object.keys(env)) await launchd("unsetenv", name);
        }
      },
    },
  }) as IosSimulator;
}

/** Installs ReadAware afresh on the test simulator, with `library` on its shelf, and starts it in English or the `locale` asked for. */
export async function launchReadAwareOnIos(options: MobileLaunchOptions = {}): Promise<DeviceApp> {
  const locale = options.locale ?? "en-US";
  await prepareIosOnce();
  const simulator = await IosSimulator.ensure(IOS_DEVICE);
  await simulator.boot();
  // Reinstalling removes the previous test's data with the app.
  await simulator.uninstall(MOBILE_IDENTIFIER);
  await simulator.install(IOS_APP);
  if (seedsLibrary(options)) {
    // A simulated app's container is a directory of this Mac: `ra` writes
    // the library where the app keeps its data (`app_data_dir`).
    const container = await simulator.dataContainer(MOBILE_IDENTIFIER);
    await makeLibrary(join(container, "Library", "Application Support", MOBILE_IDENTIFIER), options);
  }
  const libraries = [
    ...(options.turns ? [await buildInjectedLibrary("turn")] : []),
    ...(options.screenKeyboard ? [await buildInjectedLibrary("soft-keyboard")] : []),
    ...(options.sellsPlans ? [await buildInjectedLibrary("app-store", await storeKitTest())] : []),
  ];
  return launchOnSimulator({
    simulator: options.startedBy ? startedByAnotherApp(simulator, options.startedBy) : simulator,
    bundleId: MOBILE_IDENTIFIER,
    env: {
      ...(libraries.length > 0 && { DYLD_INSERT_LIBRARIES: libraries.join(":") }),
      ...(options.sellsPlans && { READAWARE_E2E_STOREKIT: join(DESKTOP, "e2e/ios/plans.storekit") }),
    },
    args: ["-AppleLanguages", `(${locale})`, "-AppleLocale", locale.replace("-", "_")],
    ready: frontendMounted,
  });
}

// Android emulator

/** The SDK, NDK and JDK the Android build and the emulator use: the environment's, else Homebrew's. */
function androidToolchain() {
  const sdk =
    process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? "/opt/homebrew/share/android-commandlinetools";
  // Gradle of the generated project runs on JDK 21, not newer ones.
  const javaHome = process.env.JAVA_HOME ?? "/opt/homebrew/opt/openjdk@21";
  const ndkDir = join(sdk, "ndk");
  const ndk =
    process.env.NDK_HOME ??
    (existsSync(ndkDir)
      ? readdirSync(ndkDir)
          .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
          .map((version) => join(ndkDir, version))
          .at(-1)
      : undefined);
  for (const [name, path] of [
    ["ANDROID_HOME", sdk],
    ["JAVA_HOME", javaHome],
    ["NDK_HOME", ndk],
  ] as const) {
    if (!path || !existsSync(path))
      throw new Error(`Set ${name}: the Android build needs it (looked at ${path ?? "nothing"})`);
  }
  return { sdk, javaHome, ndk: ndk as string };
}

function androidDevice(): AndroidEmulatorOptions {
  const { sdk, javaHome } = androidToolchain();
  return {
    sdk: { root: sdk, javaHome },
    avd: "ReadAware_E2E",
    systemImage: "system-images;android-36;google_apis;arm64-v8a",
    device: "pixel_7",
    // Apart from a developer's emulator, which starts at 5554.
    port: 5580,
  };
}

const ANDROID_APK = join(
  DESKTOP,
  "src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk",
);

/** Builds the emulator app and `ra`, and starts the test emulator for the run unless it is up already. */
export async function prepareAndroid(log: (line: string) => void = () => {}): Promise<Prepared> {
  const { sdk, javaHome, ndk } = androidToolchain();
  await buildRa(log);
  log("Building ReadAware for the Android emulator…");
  await run(
    [
      process.execPath,
      "run",
      "tauri",
      "android",
      "build",
      "--debug",
      "--target",
      "aarch64",
      "--apk",
      "--features",
      "understudy",
      "--ci",
    ],
    DESKTOP,
    { ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, NDK_HOME: ndk, JAVA_HOME: javaHome },
  );
  log("Starting the emulator ReadAware_E2E…");
  const emulator = await AndroidEmulator.start(androidDevice());
  log("Installing ReadAware on it…");
  await emulator.install(ANDROID_APK);
  // An emulator someone started stays up; one started for the run stops after it.
  return emulator.launched ? { stop: () => emulator.stop() } : {};
}

const prepareAndroidOnce = prepareOnce(prepareAndroid);

/** Clears ReadAware's data on the test emulator, puts `library` on its shelf and starts it. */
export async function launchReadAwareOnAndroid(options: MobileLaunchOptions = {}): Promise<DeviceApp> {
  await prepareAndroidOnce();
  const emulator = await AndroidEmulator.start(androidDevice());
  await emulator.forceStop(MOBILE_IDENTIFIER);
  await emulator.clearData(MOBILE_IDENTIFIER);
  // A run that was cut short leaves the emulator offline for every one after it.
  await setAndroidAirplaneMode(false);
  // The emulator's screen is a stylus's too, and its keyboard may take a tap for
  // one: it then teaches handwriting, and shows a strip of buttons instead of keys.
  await emulator.shell("settings", "put", "secure", "stylus_handwriting_enabled", "0");
  if (seedsLibrary(options)) {
    // The app keeps its data at the root of its data directory
    // (`app_data_dir`), inside the emulator: make the library here and copy it in.
    const staging = mkdtempSync(join(tmpdir(), "readaware-android-library-"));
    try {
      await makeLibrary(staging, options);
      await emulator.copyIntoApp(MOBILE_IDENTIFIER, staging);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  return launchOnEmulator({
    emulator: options.startedBy
      ? (Object.create(emulator, { launch: { value: options.startedBy } }) as AndroidEmulator)
      : emulator,
    packageName: MOBILE_IDENTIFIER,
    activity: ".MainActivity",
    ready: frontendMounted,
  });
}

/**
 * Holds the clock, the battery and the signal of a test device's status bar
 * still, so that two pictures of a screen differ by the screen alone. Answers
 * what puts them back.
 */
export async function steadyStatusBar(device: "ios" | "android"): Promise<() => Promise<void>> {
  if (device === "ios") {
    const { udid } = await IosSimulator.ensure(IOS_DEVICE);
    const bar = (...args: string[]) => run(["xcrun", "simctl", "status_bar", udid, ...args], REPO_ROOT);
    await bar("override", "--time", "9:41", "--batteryState", "charged", "--batteryLevel", "100", "--wifiBars", "3");
    return async () => {
      await bar("clear");
    };
  }
  const emulator = await testEmulator();
  const demo = (...extras: string[]) =>
    emulator.shell(
      "am",
      "broadcast",
      "-a",
      "com.android.systemui.demo",
      ...extras.flatMap((extra) => ["-e", ...extra.split("=")]),
    );
  await emulator.shell("settings", "put", "global", "sysui_demo_allowed", "1");
  await demo("command=enter");
  await demo("command=clock", "hhmm=0941");
  await demo("command=battery", "level=100", "plugged=false");
  await demo("command=notifications", "visible=false");
  return async () => {
    await demo("command=exit");
  };
}

/** The test emulator, already started by `launchReadAwareOnAndroid`. */
export function testEmulator(): Promise<AndroidEmulator> {
  return AndroidEmulator.start(androidDevice());
}

/** Presses the system Back button, as the reader's thumb or gesture does. */
export async function pressAndroidBack(): Promise<void> {
  await (await testEmulator()).shell("input", "keyevent", "KEYCODE_BACK");
}

/** Taps the screen at a point given in the page's CSS pixels: a real touch, unlike the driver's synthetic clicks. */
export async function tapAndroidScreen(point: { x: number; y: number; scale: number }): Promise<void> {
  const x = Math.round(point.x * point.scale);
  const y = Math.round(point.y * point.scale);
  await (await testEmulator()).shell("input", "tap", String(x), String(y));
}

/** Swipes a finger over the screen between two points in the page's CSS pixels, and lets go with that speed. */
export async function swipeAndroidScreen(
  from: { x: number; y: number },
  to: { x: number; y: number },
  { scale, ms = 250 }: { scale: number; ms?: number },
): Promise<void> {
  const pixels = [from.x, from.y, to.x, to.y].map((length) => String(Math.round(length * scale)));
  await (await testEmulator()).shell("input", "swipe", ...pixels, String(ms));
}

/**
 * Turns the phone while ReadAware is in front. Sensors stay off, so it keeps
 * the orientation until the next call: a suite that turns it turns it back.
 */
export async function turnAndroid(orientation: Orientation): Promise<void> {
  const emulator = await testEmulator();
  await emulator.shell("settings", "put", "system", "accelerometer_rotation", "0");
  await emulator.shell("settings", "put", "system", "user_rotation", orientation === "landscape" ? "1" : "0");
}

/**
 * Switches between gestures, the phone's default, and the three navigation
 * buttons, whose bar is taller and stands at the side of a landscape screen.
 */
export async function setAndroidNavigation(mode: "gestural" | "threebutton"): Promise<void> {
  const overlay = `com.android.internal.systemui.navbar.${mode}`;
  await (await testEmulator()).shell("cmd", "overlay", "enable-exclusive", "--category", overlay);
}

// Leaving and coming back: what a phone does to a running app between uses.

/** Sends ReadAware to the background with the Home button: the app stays alive but stops being shown. */
export async function sendAndroidAppHome(): Promise<void> {
  await (await testEmulator()).shell("input", "keyevent", "KEYCODE_HOME");
}

/** Turns the screen off, as pressing the power button does: the shown app stops being visible. */
export async function lockAndroidScreen(): Promise<void> {
  await (await testEmulator()).shell("input", "keyevent", "KEYCODE_SLEEP");
}

/** Turns the screen on and dismisses the (insecure) lock screen, back to the app that was shown. */
export async function unlockAndroidScreen(): Promise<void> {
  const emulator = await testEmulator();
  await emulator.shell("input", "keyevent", "KEYCODE_WAKEUP");
  await emulator.shell("wm", "dismiss-keyguard");
}

/** Brings the running ReadAware back to the front, as tapping its icon does (its activity is `singleTask`). */
export async function bringAndroidAppBack(): Promise<void> {
  await (await testEmulator()).launch(MOBILE_IDENTIFIER, ".MainActivity");
}

/** Turns airplane mode on or off: off the network, the emulator cannot reach the host at all. */
export async function setAndroidAirplaneMode(on: boolean): Promise<void> {
  await (await testEmulator()).shell("cmd", "connectivity", "airplane-mode", on ? "enable" : "disable");
}

/** The test simulator, already booted by `launchReadAwareOnIos`. */
export function testSimulator(): Promise<IosSimulator> {
  return IosSimulator.ensure(IOS_DEVICE);
}

/**
 * Taps the simulator's screen at a point in the page's CSS pixels, which are
 * its points. simctl has no touches; AXe sends them to the simulator without
 * bringing its window forward.
 */
export async function tapIosScreen({ x, y }: { x: number; y: number }): Promise<void> {
  if (!Bun.which("axe")) throw new Error("Touches on the iOS simulator need AXe: brew install cameroncooke/axe/axe");
  const { udid } = await testSimulator();
  await run(["axe", "tap", "-x", String(Math.round(x)), "-y", String(Math.round(y)), "--udid", udid], REPO_ROOT);
}

/** Swipes a finger over the simulator's screen between two points in the page's CSS pixels, and lets go with that speed. */
export async function swipeIosScreen(
  from: { x: number; y: number },
  to: { x: number; y: number },
  { ms = 250 }: { ms?: number } = {},
): Promise<void> {
  if (!Bun.which("axe")) throw new Error("Touches on the iOS simulator need AXe: brew install cameroncooke/axe/axe");
  const { udid } = await testSimulator();
  const points = { "--start-x": from.x, "--start-y": from.y, "--end-x": to.x, "--end-y": to.y };
  const places = Object.entries(points).flatMap(([name, at]) => [name, String(Math.round(at))]);
  // A move for every frame, as a finger makes them.
  const pace = ["--duration", String(ms / 1000), "--steps", String(Math.max(2, Math.round(ms / 16)))];
  await run(["axe", "drag", ...places, ...pace, "--udid", udid], REPO_ROOT);
}

/** Sends ReadAware to the background by opening another app (the simulator has no Home button to press). */
export async function sendIosAppHome(): Promise<void> {
  const simulator = await testSimulator();
  await run(["xcrun", "simctl", "launch", simulator.udid, "com.apple.Preferences"], REPO_ROOT);
}

/**
 * What iOS does to an app that stays in the background while others need the
 * memory: its caches are emptied, and the process WebKit does its networking
 * in, which also holds every `blob:` URL, is ended. The simulator never runs
 * short by itself.
 */
export async function reclaimIosAppMemory(): Promise<void> {
  const { udid } = await testSimulator();
  // A simulator's processes are this Mac's, all started by the `launchd_sim` that names the device.
  const processes = (await run(["ps", "-axo", "pid=,ppid=,command="], REPO_ROOT)).split("\n").map((line) => {
    const [, pid, parent, command = ""] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
    return { pid: Number(pid), parent: Number(parent), command };
  });
  const system = processes.find(({ command }) => command.startsWith("launchd_sim") && command.includes(udid))?.pid;
  const networking = processes
    .filter(({ parent, command }) => parent === system && command.includes("com.apple.WebKit.Networking"))
    .map(({ pid }) => pid);
  if (!networking.length) throw new Error("WebKit's network process was not found on the simulator");
  for (const pid of networking) process.kill(pid, "SIGKILL");
  await run(["xcrun", "simctl", "spawn", udid, "notifyutil", "-p", "org.WebKit.lowMemory"], REPO_ROOT);
}

/** Brings the running ReadAware back to the front without ending it, as tapping its icon does. */
export async function bringIosAppBack(): Promise<void> {
  const simulator = await testSimulator();
  await run(["xcrun", "simctl", "launch", simulator.udid, MOBILE_IDENTIFIER], REPO_ROOT);
}

/** Opens a link on the simulator as a tap on it in another app does. */
export async function openIosLink(url: string): Promise<void> {
  const simulator = await testSimulator();
  await run(["xcrun", "simctl", "openurl", simulator.udid, url], REPO_ROOT);
  // The system asks once, on a simulator that never opened one, whether ReadAware may.
  await run(["axe", "tap", "--label", "Open", "--wait-timeout", "3", "--udid", simulator.udid], REPO_ROOT).catch(
    () => {},
  );
}

/** Turns the phone; the app has to be launched with `turns` (see ios/turn.m). */
export async function turnIos(orientation: Orientation): Promise<void> {
  const simulator = await testSimulator();
  await run(
    ["xcrun", "simctl", "spawn", simulator.udid, "notifyutil", "-p", `com.readaware.e2e.turn.${orientation}`],
    REPO_ROOT,
  );
}
