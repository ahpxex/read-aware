/**
 * The process that keeps one sandbox running: its relay, the network between
 * the relay and each device, a fake model, a fake WebDAV server and the app
 * instances. `sandbox up` starts it detached; the other commands reach it over
 * a loopback port whose token only the user can read. When it ends, everything
 * it started ends with it, and the data stays for the next `up`.
 *
 *   bun host.ts <sandbox>
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isRunning, type LaunchedApp, PREPARED_ENV, type Viewport } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, isCompanion, isLibrarian } from "../e2e/ai";
import { crash } from "../e2e/crash";
import { type ChatRequest, FAKE_API_KEY, FAKE_MODEL_ID, FakeModel, lastUserText } from "../e2e/fake-model";
import { FakeWebdav } from "../e2e/fake-webdav";
import { FaultProxy, type ProxyLane } from "../e2e/fault-proxy";
import { accountPage, dataAndSync } from "../e2e/faulty-sync";
import { freePort, LocalRelay, removeReleased } from "../e2e/local-relay";
import { launchReadAware, OPTIMIZED_ENV, raBinary, REPO_ROOT, run } from "../e2e/readaware";
import { ACCOUNT_EMAIL, connectRelayAccount, PASSPHRASE, syncNow } from "../e2e/sync";
import { connectWebdav, installWebdav, PASSWORD, syncWebdav, USERNAME } from "../e2e/webdav";
import { type LibraryOptions, writeLibrary } from "./books";
import {
  type DeviceRecord,
  hostFile,
  LIBRARY_CACHE,
  readManifest,
  type SandboxManifest,
  sandboxDir,
  validName,
  writeManifest,
} from "./manifest";
import { applyNetworkAction, type NetworkOptions, parseNetworkAction } from "./network";

export interface UpArgs {
  devices: string[];
  locale?: string;
  viewport?: Viewport;
}

export interface DeviceStatus {
  name: string;
  running: boolean;
  pid: number | null;
  session: string | null;
  dataDir: string | null;
  log: string | null;
  offline: boolean;
}

export interface SandboxStatus {
  relay: string | null;
  account: { email: string; passphrase: string; created: boolean } | null;
  model: { baseUrl: string; apiKey: string; model: string };
  webdav: { url: string; username: string; password: string };
  devices: DeviceStatus[];
}

/** Every command the host answers, by name. */
export interface HostCommands {
  up(args: UpArgs): Promise<string>;
  status(): Promise<SandboxStatus>;
  device(args: { action: "start" | "stop" | "restart" | "crash" | "forget"; device: string }): Promise<string>;
  import(args: { device: string; files: string[]; books?: LibraryOptions }): Promise<string>;
  connect(args: { service: "account" | "webdav" | "model"; device: string }): Promise<string>;
  sync(args: { service: "account" | "webdav"; device: string }): Promise<string>;
  net(args: { lane: string; words: string[]; options: NetworkOptions }): Promise<string>;
  relay(args: { action: "halt" | "resume" }): Promise<string>;
  webdav(args: { available: boolean }): Promise<string>;
  model(args: { words: string[]; times?: number }): Promise<string>;
  down(): Promise<string>;
}

/** The files given to one `ra import`: a command line has a length limit. */
const IMPORT_BATCH = 500;

class Host implements HostCommands {
  private relayServer: LocalRelay | null = null;
  private proxy: FaultProxy | null = null;
  private readonly lanes = new Map<string, ProxyLane>();
  private readonly apps = new Map<string, LaunchedApp>();
  private readonly webdavLane: ProxyLane;
  /** Work on a device waits for the work before it. */
  private readonly queues = new Map<string, Promise<unknown>>();
  /** Starting the relay, which a second `up` must not do again. */
  private servicesReady: Promise<void> | null = null;

  constructor(
    private readonly name: string,
    private readonly manifest: SandboxManifest,
    private readonly modelServer: FakeModel,
    private readonly webdavServer: FakeWebdav,
    private readonly webdavProxy: FaultProxy,
    private readonly finished: () => void,
  ) {
    this.webdavLane = webdavProxy.lane("webdav", manifest.ports.webdavLane);
  }

  async up(args: UpArgs): Promise<string> {
    for (const name of args.devices) {
      if (!validName(name) || name === "webdav") throw new Error(`"${name}" cannot name a device`);
    }
    this.servicesReady ??= this.startRelay().catch((error) => {
      this.servicesReady = null;
      throw error;
    });
    await this.servicesReady;
    for (const name of args.devices) {
      const known = this.manifest.devices[name];
      this.manifest.devices[name] = {
        profile: known?.profile ?? null,
        lanePort: known?.lanePort ?? (await freePort()),
        locale: args.locale ?? known?.locale ?? "en-US",
        viewport: args.viewport ?? known?.viewport,
      };
    }
    this.save();
    await Promise.all(args.devices.map((name) => this.queued(name, () => this.start(name))));
    return args.devices.length > 0 ? `Running: ${args.devices.join(", ")}` : "Running, without devices";
  }

  async status(): Promise<SandboxStatus> {
    return {
      relay: this.relayServer?.origin ?? null,
      account: this.manifest.relay
        ? { email: ACCOUNT_EMAIL, passphrase: PASSPHRASE, created: this.manifest.account }
        : null,
      model: { baseUrl: this.modelServer.baseUrl, apiKey: FAKE_API_KEY, model: FAKE_MODEL_ID },
      webdav: { url: this.webdavLane.url("/dav"), username: USERNAME, password: PASSWORD },
      devices: Object.entries(this.manifest.devices).map(([name, record]) => {
        const app = this.running(name);
        return {
          name,
          running: app !== null,
          pid: app?.session.pid ?? null,
          session: app?.profile.sessionFile ?? null,
          dataDir: app?.profile.dataDir ?? null,
          log: record.profile ? join(record.profile, "app.log") : null,
          offline: this.lanes.get(name)?.offline ?? false,
        };
      }),
    };
  }

  device(args: Parameters<HostCommands["device"]>[0]): Promise<string> {
    const { device, action } = args;
    this.record(device);
    return this.queued(device, async () => {
      switch (action) {
        case "start":
          await this.start(device);
          return `${device} runs`;
        case "stop":
          await this.stop(device);
          return `${device} is closed`;
        case "restart":
          await this.stop(device);
          await this.start(device);
          return `${device} was reopened`;
        case "crash": {
          const app = this.need(device);
          await crash(app);
          return `${device} was killed; \`start\` reopens it on what it left behind`;
        }
        case "forget": {
          await this.stop(device);
          const { profile } = this.record(device);
          if (profile) await removeReleased(profile);
          delete this.manifest.devices[device];
          this.save();
          return `${device} and its data are gone`;
        }
      }
    });
  }

  import(args: Parameters<HostCommands["import"]>[0]): Promise<string> {
    return this.queued(args.device, async () => {
      // `ra` writes to the library beside the running app, which notices.
      const { dataDir } = this.need(args.device).profile;
      const files = [
        ...args.files.map((file) => resolve(file)),
        ...(args.books ? writeLibrary(LIBRARY_CACHE, args.books, console.log) : []),
      ];
      const started = performance.now();
      for (let at = 0; at < files.length; at += IMPORT_BATCH) {
        await run([raBinary(), "--data-dir", dataDir, "import", ...files.slice(at, at + IMPORT_BATCH)], REPO_ROOT);
        console.log(`${args.device}: imported ${Math.min(at + IMPORT_BATCH, files.length)} of ${files.length}`);
      }
      return `${args.device}: ${files.length} books in ${((performance.now() - started) / 1_000).toFixed(1)} s`;
    });
  }

  connect(args: Parameters<HostCommands["connect"]>[0]): Promise<string> {
    const { device, service } = args;
    return this.queued(device, async () => {
      const app = this.need(device);
      if (!this.record(device).locale.startsWith("en")) {
        throw new Error(`Connecting presses the app's English buttons; ${device} runs in another language`);
      }
      switch (service) {
        case "account": {
          this.needRelay();
          const pages = { account: accountPage, sync: dataAndSync };
          await connectRelayAccount(app, this.manifest.account ? "existing" : "new", pages);
          this.manifest.account = true;
          this.save();
          return `${device} is signed in as ${ACCOUNT_EMAIL}`;
        }
        case "webdav": {
          await installWebdav(app);
          const fresh = this.webdavServer.files().size === 0;
          await connectWebdav(app, { url: this.webdavLane.url("/dav") }, fresh ? "fresh" : "existing");
          return `${device} syncs through WebDAV, when asked to`;
        }
        case "model":
          await connectModel(app, this.modelServer);
          return `${device} talks to the fake model`;
      }
    });
  }

  sync(args: Parameters<HostCommands["sync"]>[0]): Promise<string> {
    return this.queued(args.device, async () => {
      const app = this.need(args.device);
      if (args.service === "webdav") await syncWebdav(app);
      else await syncNow(app, dataAndSync);
      return `${args.device} has nothing left to send`;
    });
  }

  async net(args: Parameters<HostCommands["net"]>[0]): Promise<string> {
    const lane = args.lane === "webdav" ? this.webdavLane : this.lanes.get(args.lane);
    if (!lane) {
      this.record(args.lane);
      throw new Error(`${args.lane} has no network to change: the sandbox has no relay, or the device never started`);
    }
    return applyNetworkAction(lane, parseNetworkAction(args.words), args.options);
  }

  async relay(args: Parameters<HostCommands["relay"]>[0]): Promise<string> {
    const relay = this.needRelay();
    if (args.action === "halt") await relay.halt();
    else await relay.resume();
    return args.action === "halt" ? "The relay is down; what it stored stays" : `The relay answers on ${relay.origin}`;
  }

  async webdav(args: Parameters<HostCommands["webdav"]>[0]): Promise<string> {
    this.webdavServer.unavailable = !args.available;
    return args.available ? "The WebDAV server answers" : "The WebDAV server answers 503 to everything";
  }

  async model(args: Parameters<HostCommands["model"]>[0]): Promise<string> {
    const [verb, ...rest] = args.words;
    const times = args.times ?? 1;
    const next = times === 1 ? "The next question" : `The next ${times} questions`;
    switch (verb) {
      case "reply": {
        const text = rest.join(" ");
        if (!text) throw new Error("model reply needs the text to answer");
        this.modelServer.respond(isQuestion, { text }, { times });
        return `${next} will get that answer`;
      }
      case "tool": {
        const [name, input = "{}"] = rest;
        if (!name) throw new Error("model tool needs a tool's name and, if it takes any, its arguments as JSON");
        const reply = { toolCalls: [{ name, arguments: JSON.parse(input) as Record<string, unknown> }] };
        this.modelServer.respond(isQuestion, reply, { times });
        return `${next} will make the model call ${name}`;
      }
      case "fail": {
        const status = Number(rest[0]);
        if (!Number.isInteger(status) || status < 400 || status > 599) {
          throw new Error("model fail needs an HTTP status from 400 to 599");
        }
        this.modelServer.respond(isQuestion, { error: { status, message: "The sandbox asked for it" } }, { times });
        return `${next} will fail with ${status}`;
      }
      case "log":
        return (
          this.modelServer.requests
            .map((request, index, all) => describeRequest(request, all.slice(0, index)))
            .slice(-20)
            .join("\n") || "No requests yet"
        );
      default:
        throw new Error("Expected: model reply <text> | tool <name> [json] | fail <status> | log");
    }
  }

  async down(): Promise<string> {
    const names = [...this.apps.keys()];
    const closed = await Promise.allSettled(names.map((name) => this.queued(name, () => this.stop(name))));
    this.proxy?.stop();
    this.webdavProxy.stop();
    await Promise.all([this.relayServer?.stop(), this.modelServer.stop(), this.webdavServer.stop()]);
    this.finished();
    const failed = closed.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    return `${this.name} is down; its data stays`;
  }

  private async startRelay(): Promise<void> {
    if (!this.manifest.relay) return;
    this.relayServer = await LocalRelay.start({
      origin: `http://127.0.0.1:${this.manifest.ports.relay}`,
      root: join(sandboxDir(this.name), "relay"),
    });
    this.proxy = FaultProxy.start(this.relayServer.origin);
  }

  private async start(name: string): Promise<void> {
    if (this.running(name)) return;
    const record = this.record(name);
    // A process that ended by itself leaves its instance to be closed.
    await this.stop(name);
    let lane = this.lanes.get(name);
    if (!lane && this.proxy) {
      lane = this.proxy.lane(name, record.lanePort);
      this.lanes.set(name, lane);
    }
    const app = await launchReadAware({
      resume: record.profile ?? undefined,
      // Without a relay, an address nothing answers on: never the build's own.
      relay: lane?.origin ?? `http://127.0.0.1:${record.lanePort}`,
      locale: record.locale,
      viewport: record.viewport,
      keepProfile: true,
      // Driven by hand: its log is there to be read, not to fail a run.
      errors: "any",
      onProfile: (profile) => {
        // Recorded before the app starts: the old profile is gone by now, and
        // a start that fails must not lose the device's data with it.
        record.profile = profile.root;
        this.save();
      },
    });
    this.apps.set(name, app);
    console.log(`${name} runs (pid ${app.session.pid}) in ${app.profile.root}`);
  }

  private async stop(name: string): Promise<void> {
    const app = this.apps.get(name);
    if (!app) return;
    await app.close();
    this.apps.delete(name);
  }

  /** The app of a device while its process lives. */
  private running(name: string): LaunchedApp | null {
    const app = this.apps.get(name);
    return app && isRunning(app.session.pid) ? app : null;
  }

  private record(name: string): DeviceRecord {
    const record = this.manifest.devices[name];
    if (!record) throw new Error(`${this.name} has no device "${name}"`);
    return record;
  }

  private need(name: string): LaunchedApp {
    this.record(name);
    const app = this.running(name);
    if (!app) throw new Error(`${name} is not running`);
    return app;
  }

  private needRelay(): LocalRelay {
    if (!this.relayServer) throw new Error(`${this.name} was made without a relay`);
    return this.relayServer;
  }

  private save(): void {
    writeManifest(this.name, this.manifest);
  }

  private queued<T>(name: string, work: () => Promise<T>): Promise<T> {
    const before = this.queues.get(name) ?? Promise.resolve();
    const result = before.then(work, work);
    // The next piece of work starts whether or not this one failed; its caller sees the failure.
    this.queues.set(
      name,
      result.catch(() => {}),
    );
    return result;
  }
}

/** A reader's question, as against the work the app gives the model by itself. */
const isQuestion = (request: ChatRequest) => isLibrarian(request) || isCompanion(request);

/** One line for `model log`: how big the request is, what was asked, and what the tools it called gave back. */
function describeRequest(request: ChatRequest, earlier: readonly ChatRequest[]): string {
  const characters = JSON.stringify(request.body).length;
  const question = lastUserText(request);
  const line = `${request.messages.length} messages, ${request.tools.length} tools, ${characters} characters: ${question.trim().split("\n", 1)[0]?.slice(0, 100)}`;
  const calls =
    request.messages.at(-1)?.role === "tool" ? request.messages.findLast((m) => m.toolCalls.length > 0) : null;
  if (!calls) return line;
  const asked = earlier.findLast((other) => lastUserText(other) === question);
  const took = asked ? ` after ${request.receivedAt - asked.receivedAt} ms` : "";
  const results = calls.toolCalls.map((call) => {
    const text = request.messages.find((m) => m.role === "tool" && m.toolCallId === call.id)?.text ?? "";
    return `\n  ${call.name} gave ${text.length} characters${took}: ${text.slice(0, 300).replace(/\s+/g, " ")}`;
  });
  return line + results.join("");
}

async function main(name: string): Promise<void> {
  const manifest = readManifest(name);
  if (!manifest) throw new Error(`There is no sandbox "${name}"`);
  const dir = sandboxDir(name);
  // Understudy puts profiles in the temporary directory; a device's data must
  // outlive the system's cleaning of it.
  const profiles = join(dir, "profiles");
  mkdirSync(profiles, { recursive: true });
  for (const variable of ["TMPDIR", "TEMP", "TMP"]) process.env[variable] = profiles;
  // `sandbox up` has built the app.
  process.env[PREPARED_ENV] = "1";
  process.env[OPTIMIZED_ENV] = manifest.optimized ? "1" : "0";

  const model = FakeModel.start(manifest.ports.model);
  model.respond(isQuestion, (request) => ({ text: `The fake model read: ${lastUserText(request).slice(0, 200)}` }));
  answerBackgroundWork(model);
  const webdav = FakeWebdav.start(USERNAME, PASSWORD, { port: manifest.ports.webdav });

  const token = crypto.randomUUID();
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const host = new Host(name, manifest, model, webdav, FaultProxy.start(new URL(webdav.url).origin), finish);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // A command may take as long as importing a large library does.
    idleTimeout: 0,
    fetch: async (request) => {
      if (request.headers.get("authorization") !== `Bearer ${token}`) return new Response(null, { status: 401 });
      const { command, args } = (await request.json()) as { command: keyof HostCommands; args: never };
      try {
        return Response.json({ result: await host[command](args) });
      } catch (error) {
        console.error(`${command}:`, error);
        return Response.json({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  });
  writeFileSync(hostFile(name), JSON.stringify({ pid: process.pid, port: server.port, token }), { mode: 0o600 });
  console.log(`Sandbox ${name}: pid ${process.pid}, port ${server.port}`);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      host.down().catch((error) => console.error("closing the sandbox:", error));
    });
  }
  await finished;
  rmSync(hostFile(name), { force: true });
  await server.stop();
}

if (import.meta.main) {
  await main(process.argv[2] ?? "");
  process.exit(0);
}
