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
import { frontendMounted, REPO_ROOT, run } from "./readaware";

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
}

/** Builds `ra`, which makes the libraries tests start with. */
async function buildRa(log: (line: string) => void): Promise<void> {
  log("Building `ra` (cargo profile e2e)…");
  await run(["cargo", "build", "--profile", "e2e", "-p", "read-aware-cli"], REPO_ROOT);
}

/** Makes a library of `books` in `dataDir` with `ra`, as the app would import them. */
async function makeLibrary(dataDir: string, books: string[]): Promise<void> {
  await run([RA_BINARY, "--data-dir", dataDir, "init"], REPO_ROOT);
  await run([RA_BINARY, "--data-dir", dataDir, "import", ...books.map((file) => resolve(file))], REPO_ROOT);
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

const IOS_DEVICE: IosSimulatorOptions = { name: "ReadAware E2E", deviceType: "iPhone 17 Pro" };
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

/** Installs ReadAware afresh on the test simulator, with `library` on its shelf, and starts it in English. */
export async function launchReadAwareOnIos(options: MobileLaunchOptions = {}): Promise<DeviceApp> {
  await prepareIosOnce();
  const simulator = await IosSimulator.ensure(IOS_DEVICE);
  await simulator.boot();
  // Reinstalling removes the previous test's data with the app.
  await simulator.uninstall(MOBILE_IDENTIFIER);
  await simulator.install(IOS_APP);
  if (options.library?.length) {
    // A simulated app's container is a directory of this Mac: `ra` writes
    // the library where the app keeps its data (`app_data_dir`).
    const container = await simulator.dataContainer(MOBILE_IDENTIFIER);
    await makeLibrary(join(container, "Library", "Application Support", MOBILE_IDENTIFIER), options.library);
  }
  return launchOnSimulator({
    simulator,
    bundleId: MOBILE_IDENTIFIER,
    args: ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"],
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
  if (options.library?.length) {
    // The app keeps its data at the root of its data directory
    // (`app_data_dir`), inside the emulator: make the library here and copy it in.
    const staging = mkdtempSync(join(tmpdir(), "readaware-android-library-"));
    try {
      await makeLibrary(staging, options.library);
      await emulator.copyIntoApp(MOBILE_IDENTIFIER, staging);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  return launchOnEmulator({
    emulator,
    packageName: MOBILE_IDENTIFIER,
    activity: ".MainActivity",
    ready: frontendMounted,
  });
}

/** The test emulator, already started by `launchReadAwareOnAndroid`. */
function testEmulator(): Promise<AndroidEmulator> {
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
