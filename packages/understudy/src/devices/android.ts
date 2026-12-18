/**
 * An Android emulator, driven through the SDK's `avdmanager`, `emulator` and
 * `adb`. Tests use a virtual device of their own, created on first use, so
 * installing, launching and clearing an app there never touches a device
 * someone develops on. It runs without a window: nothing appears on screen.
 *
 * The emulator has its own network: the app's Understudy endpoint listens on
 * the device's loopback, reached through `adb forward`, and the device
 * reaches a server on this computer (a dev server) through `adb reverse`.
 */
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { run, runBytes } from "./command";

export interface AndroidSdk {
  /** The SDK root (`ANDROID_HOME`). */
  root: string;
  /** JDK for `avdmanager` (`JAVA_HOME`). */
  javaHome?: string;
}

export interface AndroidEmulatorOptions {
  sdk: AndroidSdk;
  /** The virtual device's name; one with this name is created when none exists. */
  avd: string;
  /** The system image to create it from, e.g. `system-images;android-36;google_apis;arm64-v8a`. */
  systemImage: string;
  /** The hardware profile to create it as, e.g. `pixel_7`. */
  device: string;
  /**
   * The emulator's console port, which names it `emulator-<port>` to adb;
   * an even number from 5554 to 5682. Distinct from a developer's emulator.
   */
  port: number;
  /** Boot deadline in milliseconds. */
  timeout?: number;
}

const BOOT_TIMEOUT_MS = 240_000;
const STOP_TIMEOUT_MS = 60_000;

/**
 * Quotes an argument for the device's shell. `adb shell` joins its arguments
 * with spaces and the device's shell parses that line again, so an argument
 * with a space, a quote or a `;` would otherwise split or run as a command.
 */
function shellQuote(argument: string): string {
  return /^[\w@%+=:,./-]+$/.test(argument) ? argument : `'${argument.replaceAll("'", "'\\''")}'`;
}

export class AndroidEmulator {
  private constructor(
    readonly sdk: AndroidSdk,
    readonly serial: string,
    /** Whether `start` launched the emulator, rather than finding it running. */
    readonly launched: boolean,
  ) {}

  /** Starts the virtual device headless, creating it first if needed, and waits until Android has booted. */
  static async start(options: AndroidEmulatorOptions): Promise<AndroidEmulator> {
    const { sdk } = options;
    const serial = `emulator-${options.port}`;
    const running = await AndroidEmulator.attached(sdk, serial);
    const emulator = new AndroidEmulator(sdk, serial, !running);
    if (!running) {
      await AndroidEmulator.ensureAvd(options);
      const logDir = join(homedir(), ".android", "understudy");
      mkdirSync(logDir, { recursive: true });
      const log = openSync(join(logDir, `${options.avd}.log`), "w");
      const child = Bun.spawn(
        [
          join(sdk.root, "emulator", "emulator"),
          "-avd",
          options.avd,
          "-port",
          String(options.port),
          "-no-window",
          "-no-audio",
          "-no-boot-anim",
          "-no-snapshot-save",
        ],
        { env: { ...process.env, ANDROID_HOME: sdk.root, ANDROID_SDK_ROOT: sdk.root }, stdout: log, stderr: log },
      );
      closeSync(log);
      // The emulator outlives this process, as a device does; `stop` ends it.
      child.unref();
    }
    await emulator.waitForBoot(options.timeout ?? BOOT_TIMEOUT_MS);
    return emulator;
  }

  /** Creates the virtual device unless one with its name exists. */
  static async ensureAvd(options: AndroidEmulatorOptions): Promise<void> {
    const avdHome = process.env.ANDROID_AVD_HOME ?? join(homedir(), ".android", "avd");
    if (existsSync(join(avdHome, `${options.avd}.ini`))) return;
    const avdmanager = join(options.sdk.root, "cmdline-tools", "latest", "bin", "avdmanager");
    const child = Bun.spawn(
      [
        avdmanager,
        "create",
        "avd",
        "--name",
        options.avd,
        "--package",
        options.systemImage,
        "--device",
        options.device,
      ],
      {
        env: {
          ...process.env,
          ANDROID_HOME: options.sdk.root,
          ANDROID_SDK_ROOT: options.sdk.root,
          ...(options.sdk.javaHome ? { JAVA_HOME: options.sdk.javaHome } : {}),
        },
        // avdmanager asks whether to create a custom hardware profile.
        stdin: new TextEncoder().encode("no\n"),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    if (exitCode !== 0) throw new Error(`Could not create the virtual device ${options.avd}: ${stderr.trim()}`);
  }

  /** Runs `adb` against this emulator. */
  adb(...args: string[]): Promise<string> {
    return run([join(this.sdk.root, "platform-tools", "adb"), "-s", this.serial, ...args]);
  }

  async isRunning(): Promise<boolean> {
    return AndroidEmulator.attached(this.sdk, this.serial);
  }

  /** Whether adb lists the device `serial`. */
  private static async attached(sdk: AndroidSdk, serial: string): Promise<boolean> {
    const devices = await run([join(sdk.root, "platform-tools", "adb"), "devices"]);
    return devices.split("\n").some((line) => line.startsWith(`${serial}\t`));
  }

  async waitForBoot(timeout: number): Promise<void> {
    const deadline = Date.now() + timeout;
    for (;;) {
      if (await this.isRunning()) {
        const booted = await this.shell("getprop", "sys.boot_completed").catch(() => "");
        if (booted.trim() === "1") return;
      }
      if (Date.now() > deadline) throw new Error(`${this.serial} did not finish booting within ${timeout} ms`);
      await Bun.sleep(1_000);
    }
  }

  /**
   * Shuts the emulator down and waits until adb no longer lists it. `emu kill`
   * returns once the console accepts the command, while the emulator keeps
   * running for seconds; a run starting in that window would find it still
   * attached and take a dying device for a running one.
   */
  async stop(timeout = STOP_TIMEOUT_MS): Promise<void> {
    if (!(await this.isRunning())) return;
    await this.adb("emu", "kill");
    const deadline = Date.now() + timeout;
    while (await this.isRunning()) {
      if (Date.now() > deadline)
        throw new Error(`${this.serial} was still running ${timeout} ms after it was told to stop`);
      await Bun.sleep(500);
    }
  }

  /** Installs an APK, replacing an installed copy and keeping its data. */
  async install(apk: string): Promise<void> {
    await this.adb("install", "-r", "-t", apk);
  }

  /** Erases the app's data on this device, as a fresh install has none. */
  async clearData(packageName: string): Promise<void> {
    await this.shell("pm", "clear", packageName);
  }

  /** Lets the device reach `port` on this computer at its own `localhost:port`. */
  async reverse(port: number): Promise<void> {
    await this.adb("reverse", `tcp:${port}`, `tcp:${port}`);
  }

  /** Lets this computer reach the device's `localhost:port` at its own `127.0.0.1:port`. */
  async forward(port: number): Promise<void> {
    await this.adb("forward", `tcp:${port}`, `tcp:${port}`);
  }

  /** Ends a `forward`. */
  async removeForward(port: number): Promise<void> {
    await this.adb("forward", "--remove", `tcp:${port}`);
  }

  /** Starts an activity and waits until it has launched. */
  async launch(packageName: string, activity: string): Promise<void> {
    await this.shell("am", "start", "-W", "-n", `${packageName}/${activity}`);
  }

  async forceStop(packageName: string): Promise<void> {
    await this.shell("am", "force-stop", packageName);
  }

  /** Runs a command on the device, each argument passed as it is. */
  shell(...command: string[]): Promise<string> {
    return this.adb("shell", command.map(shellQuote).join(" "));
  }

  /** Runs a command as the app (a debuggable build), in its data directory. */
  runAs(packageName: string, ...command: string[]): Promise<string> {
    return this.shell("run-as", packageName, ...command);
  }

  /**
   * Copies a directory of this computer into the app's data directory (a
   * debuggable build), e.g. a library made for a test, merging it into
   * `target` there. The app should not be running.
   */
  async copyIntoApp(packageName: string, source: string, target = "."): Promise<void> {
    // The app's directory is private to it: stage the files where the shell
    // may write, then copy them as the app.
    const staging = `/data/local/tmp/understudy-${crypto.randomUUID()}`;
    await this.adb("push", source, staging);
    try {
      await this.runAs(packageName, "mkdir", "-p", target);
      await this.runAs(packageName, "cp", "-R", `${staging}/.`, target);
    } finally {
      await this.shell("rm", "-rf", staging);
    }
  }

  /** Captures the device's screen. */
  async screenshot(format: "png" | "jpeg" = "png"): Promise<Uint8Array> {
    if (format !== "png") throw new Error("The emulator captures PNG screenshots only");
    return runBytes([join(this.sdk.root, "platform-tools", "adb"), "-s", this.serial, "exec-out", "screencap", "-p"]);
  }
}
