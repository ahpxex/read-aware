/**
 * `bun run sandbox`: ReadAware instances that share nothing with each other,
 * with the installed app or with `bun run dev`, each with a sync server, a
 * network, a model and a WebDAV server that do what they are told.
 * See docs/development/sandbox.md.
 */
import { existsSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isRunning, type Viewport } from "@ahpx/understudy";
import { freePort, removeReleased } from "../e2e/local-relay";
import { OPTIMIZED_ENV, packageBin, prepare, raBinary, REPO_ROOT } from "../e2e/readaware";
import { DEFAULT_LIBRARY, type LibraryOptions } from "./books";
import type { HostCommands, SandboxStatus } from "./host";
import {
  hostFile,
  hostLog,
  readManifest,
  runningHost,
  sandboxDir,
  sandboxNames,
  validName,
  writeManifest,
} from "./manifest";
import { NETWORK_USAGE } from "./network";

const USAGE = `Usage: bun run sandbox <command> [arguments] [--in <sandbox>]

A sandbox is a set of devices around a relay of their own. Its data stays until
\`rm\`. Commands act on the sandbox "default" unless --in names another; several
run side by side.

  up [device…]                 build, then start the sandbox and these devices
                               (those it has, or "one"); options for new devices:
                               --locale <tag>  --viewport <w>x<h>  --no-relay
                               --no-build uses the app as it was last built
                               --optimized runs it compiled like a release, for
                               measuring; --no-optimized goes back
  down                         quit its apps and servers; the data stays
  rm                           down, and delete it with everything in it
  list                         every sandbox
  status                       addresses, accounts, processes and folders

  start | stop | restart | crash | forget <device>
                               crash kills the app outright; forget deletes the device
  show <device>                bring its window to the front (macOS)
  import <device> <file…>      add books
  import <device> --books <n>  add n made-up books (--chapters, --kilobytes of
                               text, --megabytes of pictures, --seed)
  ui <device> <arguments…>     drive it with Understudy: ui one snapshot
  ra <device> <arguments…>     run \`ra\` on its library: ra one books list
  logs <device>                its app log

  connect <device…> [--to account|webdav|model]
                               sign in to the sandbox's account (the default),
                               its WebDAV server or its fake model
  sync <device…> [--to account|webdav]
  net <device|webdav> <what>   ${NETWORK_USAGE.replace(" | truncate", "\n                               | truncate")}
                               faults meet the next request, or --times <n>, or
                               --always; --method and --path <regex> choose which;
                               --retry-after <s> with status; --seed with chaos
  relay halt | resume
  webdav down | up
  model reply <text> | tool <name> [json] | fail <status> | log   [--times <n>]`;

const OPTIONS = {
  in: { type: "string", default: "default" },
  locale: { type: "string" },
  viewport: { type: "string" },
  "no-relay": { type: "boolean" },
  "no-build": { type: "boolean" },
  optimized: { type: "boolean" },
  "no-optimized": { type: "boolean" },
  books: { type: "string" },
  chapters: { type: "string" },
  kilobytes: { type: "string" },
  megabytes: { type: "string" },
  seed: { type: "string" },
  to: { type: "string" },
  times: { type: "string" },
  always: { type: "boolean" },
  method: { type: "string" },
  path: { type: "string" },
  "retry-after": { type: "string" },
  help: { type: "boolean" },
} as const;

class UsageError extends Error {}

/** `ui` and `ra` hand on whatever follows their device, options included. */
function split(argv: string[]): { own: string[]; passed: string[] } {
  const at = argv.findIndex((word) => word === "ui" || word === "ra");
  const isCommand = at === 0 || (at === 2 && argv[0] === "--in") || (at === 1 && argv[0]?.startsWith("--in="));
  return isCommand ? { own: argv.slice(0, at + 2), passed: argv.slice(at + 2) } : { own: argv, passed: [] };
}

const { own, passed } = split(process.argv.slice(2));

async function call<K extends keyof HostCommands>(
  sandbox: string,
  command: K,
  args?: Parameters<HostCommands[K]>[0],
): Promise<Awaited<ReturnType<HostCommands[K]>>> {
  const host = runningHost(sandbox);
  if (!host) throw new UsageError(`Sandbox "${sandbox}" is not running; \`bun run sandbox up\` starts it.`);
  const response = await fetch(`http://127.0.0.1:${host.port}/`, {
    method: "POST",
    headers: { authorization: `Bearer ${host.token}` },
    body: JSON.stringify({ command, args }),
    // No deadline: an import of thousands of books takes minutes.
    timeout: false,
  } as RequestInit);
  if (!response.ok) throw new Error(`The sandbox's host answered ${response.status}`);
  const answer = (await response.json()) as { result: Awaited<ReturnType<HostCommands[K]>> } | { error: string };
  if ("error" in answer) throw new UsageError(answer.error);
  return answer.result;
}

/** Starts the host of a sandbox, detached from this terminal, and waits until it listens. */
async function startHost(sandbox: string): Promise<void> {
  rmSync(hostFile(sandbox), { force: true });
  const log = openSync(hostLog(sandbox), "a");
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "host.ts"), sandbox], {
    detached: true,
    cwd: REPO_ROOT,
    stdin: "ignore",
    stdout: log,
    stderr: log,
  });
  const deadline = Date.now() + 30_000;
  while (!existsSync(hostFile(sandbox))) {
    if (child.exitCode !== null || Date.now() > deadline) {
      throw new Error(`The sandbox did not start:\n${readFileSync(hostLog(sandbox), "utf8").slice(-4_000)}`);
    }
    await Bun.sleep(50);
  }
  child.unref();
}

function count(name: keyof typeof OPTIONS, value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new UsageError(`--${name} needs a number`);
  return parsed;
}

function viewport(value: string | undefined): Viewport | undefined {
  if (value === undefined) return undefined;
  const match = /^(\d+)x(\d+)$/.exec(value);
  if (!match) throw new UsageError(`Expected --viewport <width>x<height>, got ${value}`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

function describe(status: SandboxStatus): string {
  const lines = [
    `relay    ${status.relay ?? "none"}`,
    ...(status.account
      ? [
          `account  ${status.account.email}, passphrase "${status.account.passphrase}"${status.account.created ? "" : " (not used yet)"}`,
        ]
      : []),
    `model    ${status.model.baseUrl}, key ${status.model.apiKey}, model ${status.model.model}`,
    `webdav   ${status.webdav.url}, ${status.webdav.username} / ${status.webdav.password}`,
  ];
  for (const device of status.devices) {
    lines.push(
      "",
      `${device.name}  ${device.running ? `pid ${device.pid}` : "closed"}${device.offline ? ", offline" : ""}`,
    );
    if (device.dataDir) lines.push(`  data   ${device.dataDir}`);
    if (device.log) lines.push(`  log    ${device.log}`);
  }
  return lines.join("\n");
}

async function runningDevice(sandbox: string, name: string) {
  const device = (await call(sandbox, "status")).devices.find((candidate) => candidate.name === name);
  if (!device) throw new UsageError(`${sandbox} has no device "${name}"`);
  if (!device.running || !device.dataDir || !device.session) throw new UsageError(`${name} is not running`);
  return { ...device, dataDir: device.dataDir, session: device.session };
}

/** Runs a command in this terminal and ends with its exit code. */
async function handOver(command: string[], cwd = process.cwd()): Promise<void> {
  const child = Bun.spawn(command, { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  process.exitCode = await child.exited;
}

async function main(): Promise<void> {
  const { values: flags, positionals } = parseArgs({ args: own, allowPositionals: true, options: OPTIONS });
  const [command, ...rest] = positionals;
  const sandbox = flags.in;
  if (flags.help || !command) return console.log(USAGE);
  if (!validName(sandbox)) throw new UsageError(`"${sandbox}" cannot name a sandbox`);
  const need = (at: number, what: string): string => {
    const word = rest[at];
    if (word === undefined) throw new UsageError(`${command} needs ${what}`);
    return word;
  };

  switch (command) {
    case "up": {
      let manifest = readManifest(sandbox);
      const optimized = flags.optimized ?? (flags["no-optimized"] ? false : (manifest?.optimized ?? false));
      if (runningHost(sandbox) && optimized !== (manifest?.optimized ?? false)) {
        throw new UsageError(`${sandbox} runs the other build; \`down\` first`);
      }
      process.env[OPTIMIZED_ENV] = optimized ? "1" : "0";
      if (!flags["no-build"]) await prepare(console.log);
      if (!manifest) {
        const [relay, model, webdav, webdavLane] = [
          await freePort(),
          await freePort(),
          await freePort(),
          await freePort(),
        ];
        manifest = {
          version: 1,
          relay: !flags["no-relay"],
          optimized,
          ports: { relay, model, webdav, webdavLane },
          account: false,
          devices: {},
        };
        mkdirSync(sandboxDir(sandbox), { recursive: true });
        writeManifest(sandbox, manifest);
      } else if (flags["no-relay"] && manifest.relay) {
        throw new UsageError(`${sandbox} already has a relay; --no-relay is for a new sandbox`);
      } else if (optimized !== (manifest.optimized ?? false)) {
        manifest.optimized = optimized;
        writeManifest(sandbox, manifest);
      }
      if (!runningHost(sandbox)) await startHost(sandbox);
      const known = Object.keys(manifest.devices);
      const devices = rest.length > 0 ? rest : known.length > 0 ? known : ["one"];
      await call(sandbox, "up", {
        devices,
        locale: flags.locale,
        viewport: viewport(flags.viewport),
      });
      return console.log(describe(await call(sandbox, "status")));
    }
    case "down":
      return console.log(await call(sandbox, "down"));
    case "rm": {
      if (!readManifest(sandbox)) throw new UsageError(`There is no sandbox "${sandbox}"`);
      const host = runningHost(sandbox);
      if (host) {
        await call(sandbox, "down");
        // The host drops its address file before it ends, and has its log open until then.
        const deadline = Date.now() + 15_000;
        while (isRunning(host.pid) && Date.now() < deadline) await Bun.sleep(50);
      }
      await removeReleased(sandboxDir(sandbox));
      return console.log(`${sandbox} is gone`);
    }
    case "list": {
      const names = sandboxNames();
      return console.log(
        names.map((name) => `${name}  ${runningHost(name) ? "running" : "down"}`).join("\n") || "No sandboxes",
      );
    }
    case "status":
      return console.log(describe(await call(sandbox, "status")));
    case "start":
    case "stop":
    case "restart":
    case "crash":
    case "forget":
      return console.log(await call(sandbox, "device", { action: command, device: need(0, "a device") }));
    case "show": {
      if (process.platform !== "darwin") throw new UsageError("show works on macOS only");
      const { pid } = await runningDevice(sandbox, need(0, "a device"));
      // Isolated instances have no Dock icon to click.
      const script = `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).activateWithOptions($.NSApplicationActivateAllWindows)`;
      return handOver(["osascript", "-l", "JavaScript", "-e", script]);
    }
    case "import": {
      const device = need(0, "a device");
      const books: LibraryOptions | undefined =
        flags.books === undefined
          ? undefined
          : {
              count: count("books", flags.books, 0),
              chapters: Math.max(1, count("chapters", flags.chapters, DEFAULT_LIBRARY.chapters)),
              kilobytes: count("kilobytes", flags.kilobytes, DEFAULT_LIBRARY.kilobytes),
              megabytes: count("megabytes", flags.megabytes, DEFAULT_LIBRARY.megabytes),
              seed: count("seed", flags.seed, DEFAULT_LIBRARY.seed),
            };
      // Paths are this terminal's; the host runs elsewhere.
      const files = rest
        .slice(1)
        .map((file) => Bun.resolveSync(file.startsWith("/") ? file : `./${file}`, process.cwd()));
      if (files.length === 0 && !books) throw new UsageError("import needs files, or --books <n>");
      return console.log(await call(sandbox, "import", { device, files, books }));
    }
    case "ui": {
      const { session } = await runningDevice(sandbox, need(0, "a device"));
      const desktop = join(REPO_ROOT, "apps/desktop");
      return handOver([packageBin(desktop, "understudy"), "--session", session, ...passed]);
    }
    case "ra": {
      const { dataDir } = await runningDevice(sandbox, need(0, "a device"));
      process.env[OPTIMIZED_ENV] = readManifest(sandbox)?.optimized ? "1" : "0";
      return handOver([raBinary(), "--data-dir", dataDir, ...passed]);
    }
    case "logs": {
      const name = need(0, "a device");
      const device = (await call(sandbox, "status")).devices.find((candidate) => candidate.name === name);
      if (!device?.log) throw new UsageError(`${name} has no log`);
      return console.log(readFileSync(device.log, "utf8"));
    }
    case "connect":
    case "sync": {
      need(0, "a device");
      const service = flags.to ?? "account";
      if (service !== "account" && service !== "webdav" && (command === "sync" || service !== "model")) {
        throw new UsageError(`${command} --to takes account or webdav${command === "connect" ? " or model" : ""}`);
      }
      // One after another: the first device sets the account's passphrase.
      for (const device of rest) {
        console.log(
          command === "connect"
            ? await call(sandbox, "connect", { service: service as "account" | "webdav" | "model", device })
            : await call(sandbox, "sync", { service: service as "account" | "webdav", device }),
        );
      }
      return;
    }
    case "net":
      return console.log(
        await call(sandbox, "net", {
          lane: need(0, "a device, or webdav"),
          words: rest.slice(1),
          options: {
            times: flags.times === undefined ? undefined : count("times", flags.times, 1),
            always: flags.always,
            method: flags.method,
            path: flags.path,
            retryAfter: flags["retry-after"] === undefined ? undefined : count("retry-after", flags["retry-after"], 0),
            seed: flags.seed === undefined ? undefined : count("seed", flags.seed, 1),
          },
        }),
      );
    case "relay": {
      const action = need(0, "halt or resume");
      if (action !== "halt" && action !== "resume") throw new UsageError("Expected: relay halt | resume");
      return console.log(await call(sandbox, "relay", { action }));
    }
    case "webdav": {
      const action = need(0, "down or up");
      if (action !== "down" && action !== "up") throw new UsageError("Expected: webdav down | up");
      return console.log(await call(sandbox, "webdav", { available: action === "up" }));
    }
    case "model":
      return console.log(
        await call(sandbox, "model", {
          words: rest,
          times: flags.times === undefined ? undefined : count("times", flags.times, 1),
        }),
      );
    default:
      throw new UsageError(`Unknown command ${command}.\n\n${USAGE}`);
  }
}

main().catch((error: unknown) => {
  // A mistake in the command, or what the sandbox answered, needs no stack.
  console.error(error instanceof UsageError || !(error instanceof Error) ? String((error as Error).message) : error);
  process.exitCode = 1;
});
