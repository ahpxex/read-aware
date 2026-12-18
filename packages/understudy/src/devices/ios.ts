/**
 * An iOS simulator, driven through `xcrun simctl`. Tests use a simulator of
 * their own, created on first use, so installing, launching and resetting an
 * app there never touches a simulator someone develops on. It boots without
 * the Simulator app: nothing appears on screen.
 *
 * A simulated app runs as a process of this Mac, so its Understudy endpoint
 * listens on this Mac's loopback and its data container is a directory here.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "./command";

interface SimctlDevice {
  udid: string;
  name: string;
  state: string;
  isAvailable: boolean;
}

interface SimctlRuntime {
  identifier: string;
  version: string;
  platform?: string;
  isAvailable: boolean;
  supportedDeviceTypes?: { name: string; identifier: string }[];
}

const simctl = (...args: string[]) => run(["xcrun", "simctl", ...args]);

/** Compares dotted versions numerically: 26.0.1 > 18.6. */
function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export interface IosSimulatorOptions {
  /** The simulator's name; one with this name is created when none exists. */
  name: string;
  /** The device type to create it as, by name, e.g. "iPhone 17 Pro". */
  deviceType: string;
}

export class IosSimulator {
  private constructor(
    readonly udid: string,
    readonly name: string,
  ) {}

  /** The simulator named `name`, created on the newest iOS runtime when it does not exist yet. */
  static async ensure(options: IosSimulatorOptions): Promise<IosSimulator> {
    const devices = JSON.parse(await simctl("list", "devices", "--json")) as {
      devices: Record<string, SimctlDevice[]>;
    };
    const existing = Object.values(devices.devices)
      .flat()
      .find((device) => device.name === options.name && device.isAvailable);
    if (existing) return new IosSimulator(existing.udid, existing.name);

    const runtimes = (JSON.parse(await simctl("list", "runtimes", "--json")) as { runtimes: SimctlRuntime[] }).runtimes
      .filter((runtime) => runtime.isAvailable && (runtime.platform ?? "iOS") === "iOS")
      .sort((a, b) => compareVersions(b.version, a.version));
    const runtime = runtimes.find((candidate) =>
      candidate.supportedDeviceTypes?.some((type) => type.name === options.deviceType),
    );
    if (!runtime) throw new Error(`No installed iOS runtime supports a ${options.deviceType}`);
    const type = runtime.supportedDeviceTypes?.find((candidate) => candidate.name === options.deviceType);
    const udid = (
      await simctl("create", options.name, type?.identifier ?? options.deviceType, runtime.identifier)
    ).trim();
    return new IosSimulator(udid, options.name);
  }

  async state(): Promise<string> {
    const devices = JSON.parse(await simctl("list", "devices", "--json")) as {
      devices: Record<string, SimctlDevice[]>;
    };
    return (
      Object.values(devices.devices)
        .flat()
        .find((device) => device.udid === this.udid)?.state ?? "Unknown"
    );
  }

  /**
   * Boots the simulator headless unless it runs already, and waits until it
   * has finished booting. Resolves to whether this call booted it.
   */
  async boot(): Promise<boolean> {
    const booting = (await this.state()) !== "Booted";
    if (booting) await simctl("boot", this.udid);
    await simctl("bootstatus", this.udid, "-b");
    return booting;
  }

  async shutdown(): Promise<void> {
    if ((await this.state()) === "Booted") await simctl("shutdown", this.udid);
  }

  /** Installs an `.app` bundle built for the simulator, replacing an installed copy and keeping its data. */
  async install(appBundle: string): Promise<void> {
    await simctl("install", this.udid, appBundle);
  }

  /** Removes the app and its data from this simulator; nothing happens if it is not installed. */
  async uninstall(bundleId: string): Promise<void> {
    await run(["xcrun", "simctl", "uninstall", this.udid, bundleId]);
  }

  /** The app's data container on this Mac: its Documents, Library and tmp. */
  async dataContainer(bundleId: string): Promise<string> {
    return (await simctl("get_app_container", this.udid, bundleId, "data")).trim();
  }

  /**
   * Starts the app, ending a running instance first, with `env` in its
   * environment and `args` as its arguments. Resolves to its process id.
   */
  async launch(bundleId: string, options: { env?: Record<string, string>; args?: string[] } = {}): Promise<number> {
    // simctl hands the app every SIMCTL_CHILD_-prefixed variable, unprefixed.
    const env = Object.fromEntries(
      Object.entries(options.env ?? {}).map(([name, value]) => [`SIMCTL_CHILD_${name}`, value]),
    );
    const output = await run(
      ["xcrun", "simctl", "launch", "--terminate-running-process", this.udid, bundleId, ...(options.args ?? [])],
      { env },
    );
    const pid = Number(output.trim().split(":").at(-1));
    if (!Number.isInteger(pid) || pid <= 0) throw new Error(`simctl launch printed no process id: ${output}`);
    return pid;
  }

  /** Ends the app if it runs. */
  async terminate(bundleId: string): Promise<void> {
    // With nothing to terminate simctl exits with ESRCH (3): the state wanted here.
    await run(["xcrun", "simctl", "terminate", this.udid, bundleId], { allow: [3] });
  }

  /** Captures the simulator's screen. */
  async screenshot(format: "png" | "jpeg" = "png"): Promise<Uint8Array> {
    const dir = mkdtempSync(join(tmpdir(), "understudy-ios-"));
    const file = join(dir, `screen.${format === "jpeg" ? "jpg" : "png"}`);
    try {
      await simctl("io", this.udid, "screenshot", `--type=${format}`, file);
      return await Bun.file(file).bytes();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
