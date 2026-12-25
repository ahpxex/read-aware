/**
 * Model-based sync runs: several devices, each the real engine over a
 * contract-faithful store (sync-model-device.ts), writing, syncing, crashing
 * and signing out at random over one backend — the relay in process or the
 * WebDAV plugin's feed — while a scheduler holds every request and lets them
 * through in an order it picks, failing the ones it picks. Then the faults
 * heal and the devices sync until nothing moves, and the end state is
 * checked against what the commands wrote.
 *
 * A scenario is plain data (`Scenario`), so a failure fast-check shrank can
 * be pasted into a named regression test and replayed exactly.
 */
import fc from "fast-check";
import type { PlainEvent } from "@/platform/sync-envelope";
import { blobContentDigest } from "@/platform/sync-envelope";
import { createSyncEngine, type SyncEngine, type SyncRelayApi } from "@/platform/sync/sync-engine";
import { testMasterKey } from "@/platform/sync/sync-test-kit";
import { ModelDevice, projectionOf } from "./sync-model-device";
import { anotherDevice, type NetworkFault, type RealRelay, realRelay } from "./sync-relay";
import { type DavFault, feedCursorPosition, journalStore, type WebdavFolder, webdavFolder } from "./webdav-server";

// ── Scenarios ─────────────────────────────────────────────────────────────────

export type Fate =
  | "ok"
  | "lose"
  | "drop"
  | "timeout"
  | "5xx"
  | "429"
  | "truncate"
  | "replay"
  | "full"
  | "locked"
  | "torn";

type WriteKind =
  | "note"
  | "bignote"
  | "import"
  | "remove"
  | "font"
  | "unfont"
  /** Another picture as a book's cover: the one key whose content changes. */
  | "cover";

export type Command =
  /** A local write on device `dev` (the `n`th choice among what fits). */
  | { t: "write"; dev: number; kind: WriteKind; n: number }
  /** Start a cycle, or a lazy download of a file the device lacks. */
  | { t: "start"; dev: number; op: "sync" | "fetch"; n: number }
  /** Let the `pick`th held request through, with `fate`. */
  | { t: "deliver"; pick: number; fate: Fate }
  /** Kill the app now, or just before its `calls`th next store call. */
  | { t: "crash"; dev: number; calls: number | null }
  | { t: "signout"; dev: number }
  | { t: "signin"; dev: number }
  | { t: "tick"; ms: number }
  /** Another device joins the account (up to four). */
  | { t: "join" }
  /** The account moves to a paid plan (room) or back to the free one. */
  | { t: "tier"; paid: boolean }
  /** The relay's per-account request budget (null: unlimited). */
  | { t: "throttle"; perMinute: number | null };

export type Backend = "relay" | "webdav";

export type Scenario = {
  backend: Backend;
  /** Events per push batch / pull page. */
  batchSize: number;
  /** The free plan's blob room is small enough to refuse uploads. */
  tightQuota: boolean;
  commands: Command[];
};

const MAX_DEVICES = 4;

export function scenarioArbitrary(backend: Backend, maxCommands: number): fc.Arbitrary<Scenario> {
  const dev = fc.nat(MAX_DEVICES - 1);
  const fate: fc.Arbitrary<Fate> = fc.oneof(
    { weight: 12, arbitrary: fc.constant<Fate>("ok") },
    {
      weight: 4,
      arbitrary: fc.constantFrom<Fate>(
        "lose",
        "drop",
        "timeout",
        "5xx",
        "429",
        "truncate",
        "replay",
        "full",
        "locked",
        "torn",
      ),
    },
  );
  const command: fc.Arbitrary<Command> = fc.oneof(
    {
      weight: 6,
      arbitrary: fc.record({
        t: fc.constant("write" as const),
        dev,
        kind: fc.constantFrom<WriteKind>(
          "note",
          "bignote",
          "import",
          "import",
          "remove",
          "font",
          "unfont",
          "cover",
          "cover",
        ),
        n: fc.nat(1_000),
      }),
    },
    {
      weight: 5,
      arbitrary: fc.record({
        t: fc.constant("start" as const),
        dev,
        op: fc.constantFrom("sync", "sync", "fetch") as fc.Arbitrary<"sync" | "fetch">,
        n: fc.nat(1_000),
      }),
    },
    { weight: 14, arbitrary: fc.record({ t: fc.constant("deliver" as const), pick: fc.nat(50), fate }) },
    {
      weight: 1,
      arbitrary: fc.record({
        t: fc.constant("crash" as const),
        dev,
        calls: fc.option(fc.nat(12), { nil: null }),
      }),
    },
    { weight: 1, arbitrary: fc.record({ t: fc.constant("signout" as const), dev }) },
    { weight: 1, arbitrary: fc.record({ t: fc.constant("signin" as const), dev }) },
    { weight: 1, arbitrary: fc.record({ t: fc.constant("tick" as const), ms: fc.integer({ min: 1, max: 120_000 }) }) },
    { weight: 1, arbitrary: fc.record({ t: fc.constant("join" as const) }) },
    { weight: 1, arbitrary: fc.record({ t: fc.constant("tier" as const), paid: fc.boolean() }) },
    {
      weight: 1,
      arbitrary: fc.record({
        t: fc.constant("throttle" as const),
        perMinute: fc.option(fc.integer({ min: 3, max: 30 }), { nil: null }),
      }),
    },
  );
  return fc.record({
    backend: fc.constant(backend),
    batchSize: fc.integer({ min: 2, max: 5 }),
    tightQuota: fc.boolean(),
    commands: fc.array(command, { minLength: 1, maxLength: maxCommands, size: "max" }),
  });
}

// ── The world a scenario runs in ──────────────────────────────────────────────

const ENGINE_OPTIONS = {
  blobChunkBytes: 64,
  maxEventBytes: 700,
  blobBatchSize: 3,
  checkpointPublish: { minEvents: 6, everyEvents: 6, retryMs: 0 },
};

/** How long the healing takes in simulated time: past every Retry-After and
 *  per-process throttle (the engine's quota probe waits 30 minutes). */
const HEAL_MS = 31 * 60_000;

/** Held requests and quiescence: rounds of one cycle per device. */
const MAX_FINAL_ROUNDS = 16;

type Held = { dev: number; label: string; release: (fate: Fate | null) => void };

type Device = {
  index: number;
  model: ModelDevice;
  /** This device's relay port for its current incarnation. */
  relay: SyncRelayApi;
  engine: SyncEngine;
  /** The current incarnation's running operations. */
  busy: { sync: boolean; fetch: boolean };
  /** The store incarnation the engine was built on. */
  incarnation: number;
  /** Relay only: this device's session. */
  session: RealRelay | null;
  /** WebDAV only: the feed journal the host keeps in KV. */
  journal: ReturnType<typeof journalStore>;
};

export type RunReport = {
  devices: number;
  events: number;
  blobs: number;
  /** Rounds the healed devices took to stop moving. */
  rounds: number;
  /** Failures the operations ended with while faults were live (expected). */
  operationErrors: number;
};

const bytesFor = (seed: number, length: number) =>
  new Uint8Array(length).map((_, i) => (seed * 131 + i * 17 + (i >> 3)) % 256);
const FONT_FILES = [0, 1, 2].map((i) => bytesFor(1_000 + i, 90 + i * 40));

function relayFault(fate: Fate, method: string): NetworkFault | null {
  switch (fate) {
    case "ok":
      return null;
    case "lose":
      return { kind: "lose-response" };
    case "drop":
      return { kind: "drop" };
    case "timeout":
      return { kind: "timeout" };
    case "5xx":
    case "locked":
      return { kind: "status", status: 503 };
    case "429":
      return { kind: "status", status: 429, code: "relay/rate-limited", retryAfterSeconds: 1 };
    case "truncate":
    case "torn":
      return { kind: "truncate" };
    case "replay":
      return method === "GET" ? { kind: "replay" } : null;
    case "full":
      return { kind: "status", status: 502 };
  }
}

function davFault(fate: Fate, method: string): DavFault | null {
  switch (fate) {
    case "ok":
    case "replay":
      return null;
    case "lose":
    case "timeout":
      return { kind: "lose-response" };
    case "drop":
      return { kind: "drop" };
    case "5xx":
      return { kind: "status", status: 503 };
    case "429":
      return { kind: "status", status: 429 };
    case "full":
      return { kind: "status", status: 507 };
    case "locked":
      return { kind: "status", status: 423 };
    case "truncate":
    case "torn":
      return method === "PUT" ? { kind: "torn-put" } : method === "GET" ? { kind: "absent" } : null;
  }
}

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

export class ScenarioFailure extends Error {
  constructor(
    message: string,
    readonly trace: string[],
  ) {
    super(`${message}\n--- trace (last 40) ---\n${trace.slice(-40).join("\n")}`);
    this.name = "ScenarioFailure";
  }
}

/** Run one scenario to its end state and check it; throws ScenarioFailure. */
export async function runScenario(scenario: Scenario): Promise<RunReport> {
  let now = 1_700_000_000_000;
  const trace: string[] = [];
  const violations: string[] = [];
  const held: Held[] = [];
  let autoDeliver = false;
  const operations = new Set<Promise<unknown>>();
  let operationErrors = 0;
  /** The content each blob key was written with (one content per key). */
  const truthBlobs = new Map<string, Uint8Array>();
  /** What each device last chose as a cover, by key. */
  const chosenCovers = new Map<string, Map<number, Uint8Array>>();
  /** Every event any device committed. */
  const truthEvents = new Map<string, PlainEvent>();
  let bookCounter = 0;

  const fail = (message: string): never => {
    throw new ScenarioFailure(message, trace);
  };

  // ── The backend ──
  const primary =
    scenario.backend === "relay"
      ? await realRelay({ config: scenario.tightQuota ? { maxAccountBlobBytes: 2_500 } : {} })
      : null;
  const folder: WebdavFolder | null = scenario.backend === "webdav" ? webdavFolder() : null;

  /** Hold a request; checks what it carries against the sender's bookkeeping. */
  function hold(dev: number, label: string): Promise<Fate | null> {
    if (autoDeliver) return Promise.resolve(null);
    return new Promise((release) => held.push({ dev, label, release }));
  }

  function checkEventsSent(device: Device, ids: string[], label: string) {
    for (const id of ids) {
      if (device.model.syncState(id) === "synced") {
        violations.push(`device ${device.index} sent ${id} again after it was acknowledged (${label})`);
      }
    }
  }

  const devices: Device[] = [];

  async function attach(device: Device) {
    const dev = device.index;
    // This run of the app: once its process dies it starts no new request.
    const incarnation = device.model.alive;
    const alive = () => device.model.alive === incarnation;
    if (primary) {
      const session = device.session ?? (dev === 0 ? primary : await anotherDevice(primary));
      device.session = session;
      session.network.gate = async (route, request) => {
        const label = `${route.method} ${route.path}${route.url.search}`;
        if (route.method === "POST" && route.path === "/v1/events") {
          const body = (await request.json()) as { events: Array<{ id: string }> };
          checkEventsSent(
            device,
            body.events.map((event) => event.id),
            label,
          );
        }
        if (route.method === "PUT" && route.path.startsWith("/v1/blobs/")) {
          const key = decodeURIComponent(route.path.slice("/v1/blobs/".length));
          if (device.model.blobState(key) === "synced") {
            violations.push(`device ${dev} uploaded ${key} again while it was synced (${label})`);
          }
        }
        const fate = await hold(dev, label);
        return fate ? relayFault(fate, route.method) : null;
      };
      device.relay = session.clientFor(alive);
    } else if (folder) {
      device.relay = folder.device(device.model.deviceId, device.journal, () => now, alive);
    }
    device.incarnation = incarnation;
    device.engine = createSyncEngine({
      store: device.model.handle(),
      relay: device.relay,
      masterKey: () => testMasterKey,
      observe: (stamps) => device.model.observe(stamps),
      batchSize: scenario.batchSize,
      now: () => now,
      ...ENGINE_OPTIONS,
    });
  }

  if (folder) {
    // One folder, one wire: the gate tells devices apart by the path's
    // device directory where it can, and otherwise by who is waiting.
    folder.network.gate = async (route, init) => {
      const label = `${route.method} /${route.path}`;
      const batch = /^ReadAware\/events\/([^/]+)\/(\d+)\.json$/.exec(route.path);
      if (route.method === "PUT" && batch && init.body instanceof Uint8Array) {
        const device = devices.find((candidate) => candidate.model.deviceId === batch[1]);
        const ids = (JSON.parse(new TextDecoder().decode(init.body)) as Array<{ id: string }>).map((e) => e.id);
        if (device) checkEventsSent(device, ids, label);
      }
      const fate = await hold(-1, label);
      return fate ? davFault(fate, route.method) : null;
    };
  }

  async function addDevice() {
    const index = devices.length;
    const device: Device = {
      index,
      model: new ModelDevice(`dev-${index}`, () => now, scenario.backend === "webdav" ? feedCursorPosition : undefined),
      relay: null as unknown as SyncRelayApi,
      engine: null as unknown as SyncEngine,
      busy: { sync: false, fetch: false },
      incarnation: 0,
      session: null,
      journal: journalStore(),
    };
    devices.push(device);
    await attach(device);
    trace.push(`join dev-${index}`);
  }

  await addDevice();
  await addDevice();

  function start(device: Device, op: "sync" | "fetch", n: number) {
    if (device.busy[op]) return;
    let run: Promise<unknown>;
    if (op === "sync") {
      run = device.engine.syncOnce();
    } else {
      const { referenced, books } = device.model.projection();
      const covers = [...chosenCovers.keys()].filter((key) => books.has(key.slice("cover:".length)));
      const missing = [...referenced, ...covers].filter((key) => !device.model.bytesOf(key));
      if (missing.length === 0) return;
      run = device.engine.fetchBlob(missing[n % missing.length]);
    }
    const incarnation = device.model.alive;
    device.busy[op] = true;
    const tracked = run
      .then((outcome) => trace.push(`  dev-${device.index} ${op} → ${JSON.stringify(outcome)}`))
      .catch((error: unknown) => {
        operationErrors += 1;
        trace.push(`  dev-${device.index} ${op} failed: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        if (device.model.alive === incarnation) device.busy[op] = false;
        operations.delete(tracked);
      });
    operations.add(tracked);
  }

  function write(device: Device, kind: Extract<Command, { t: "write" }>["kind"], n: number) {
    const model = device.model;
    const commit = (type: string, payload: Record<string, unknown>) => {
      const event = model.commitLocal(type, payload);
      truthEvents.set(event.id, event);
      trace.push(`  dev-${device.index} ${type} ${JSON.stringify(payload).slice(0, 80)}`);
    };
    const { books, fonts } = model.projection();
    switch (kind) {
      case "note":
        commit("note.added", { text: `note ${n}` });
        return;
      case "bignote":
        // Past maxEventBytes: the record carries a reference, the body a blob.
        commit("note.added", { text: `long note ${n} `.repeat(60) });
        return;
      case "import": {
        bookCounter += 1;
        const bookId = `${model.deviceId}-book-${bookCounter}`;
        const key = `bookfile:${bookId}`;
        const bytes = bytesFor(bookCounter * 7 + n, 1 + (n % 300));
        truthBlobs.set(key, bytes);
        model.putBlob(key, bytes);
        commit("book.imported", { bookId, format: "epub" });
        return;
      }
      case "remove": {
        const live = [...books.keys()];
        if (live.length > 0) commit("book.removed", { bookId: live[n % live.length] });
        return;
      }
      case "cover": {
        const live = [...books.keys()];
        if (live.length === 0) return;
        const key = `cover:${live[n % live.length]}`;
        // One size for all: only their content tells two covers apart.
        const bytes = bytesFor(2_000 + n, 80);
        model.putBlob(key, bytes);
        chosenCovers.set(key, (chosenCovers.get(key) ?? new Map()).set(device.index, bytes));
        trace.push(`  dev-${device.index} ${key} is ${blobContentDigest(bytes).slice(0, 8)}`);
        return;
      }
      case "font": {
        const bytes = FONT_FILES[n % FONT_FILES.length];
        const sha = blobContentDigest(bytes);
        const key = `userfont:${sha}`;
        truthBlobs.set(key, bytes);
        model.putBlob(key, bytes);
        commit("userFont.imported", { fontId: sha, blobKey: key });
        return;
      }
      case "unfont": {
        const live = [...fonts.keys()];
        if (live.length > 0) commit("userFont.removed", { fontId: live[n % live.length] });
        return;
      }
    }
  }

  async function crash(device: Device, calls: number | null) {
    if (calls !== null) {
      device.model.crashBeforeCall(calls);
      trace.push(`dev-${device.index} will crash before store call +${calls}`);
      return;
    }
    device.model.crash();
    device.busy = { sync: false, fetch: false };
    trace.push(`dev-${device.index} crashed; restarting`);
    await attach(device);
  }

  /** A device whose armed crash fired restarts on its next command. */
  async function restartIfDead(device: Device) {
    if (device.incarnation === device.model.alive) return;
    device.busy = { sync: false, fetch: false };
    trace.push(`dev-${device.index} restarted after its crash`);
    await attach(device);
  }

  // ── Run the commands ──
  for (const command of scenario.commands) {
    trace.push(JSON.stringify(command));
    const device = "dev" in command ? devices[command.dev % devices.length] : null;
    if (device) await restartIfDead(device);
    switch (command.t) {
      case "write":
        write(device as Device, command.kind, command.n);
        break;
      case "start":
        start(device as Device, command.op, command.n);
        break;
      case "deliver": {
        if (held.length === 0) break;
        const [request] = held.splice(command.pick % held.length, 1);
        trace.push(`  → ${request.label} [${command.fate}]`);
        request.release(command.fate);
        break;
      }
      case "crash":
        await crash(device as Device, command.calls);
        break;
      case "signout":
        await (device as Device).session?.signOut();
        break;
      case "signin":
        await (device as Device).session?.signInAgain();
        break;
      case "tick":
        now += command.ms;
        primary?.server.advance(command.ms);
        break;
      case "join":
        if (devices.length < MAX_DEVICES) await addDevice();
        break;
      case "tier":
        await primary?.setTier(command.paid ? "sync" : "free");
        break;
      case "throttle":
        primary?.server.limitAccountRequests(command.perMinute ?? Number.POSITIVE_INFINITY);
        break;
    }
    await flush();
  }

  // ── Heal: every held request goes through, faults stop, accounts recover ──
  trace.push("--- heal ---");
  autoDeliver = true;
  for (const request of held.splice(0)) request.release(null);
  for (let guard = 0; operations.size > 0; guard += 1) {
    if (guard > 1_000) fail("operations never settled after the faults healed");
    await Promise.allSettled([...operations]);
  }
  primary?.server.limitAccountRequests(Number.POSITIVE_INFINITY);
  await primary?.setTier("sync");
  // Time passes too: past every Retry-After and every per-process throttle.
  now += HEAL_MS;
  primary?.server.advance(HEAL_MS);
  for (const device of devices) {
    device.model.disarmCrash();
    device.session?.network.heal();
    if (device.session) await device.session.signInAgain();
    await restartIfDead(device);
  }

  // ── Quiescence: cycles until a full round moves nothing ──
  let rounds = 0;
  for (;;) {
    rounds += 1;
    if (rounds > MAX_FINAL_ROUNDS) fail(`no quiescence after ${MAX_FINAL_ROUNDS} rounds (livelock)`);
    let moved = 0;
    for (const device of devices) {
      let outcome: Awaited<ReturnType<SyncEngine["syncOnce"]>>;
      try {
        outcome = await device.engine.syncOnce();
      } catch (error) {
        fail(`dev-${device.index}'s healed cycle failed: ${error instanceof Error ? error.stack : String(error)}`);
        throw error;
      }
      trace.push(`round ${rounds} dev-${device.index} ${JSON.stringify(outcome)}`);
      if (outcome.uploadErrorCode) fail(`dev-${device.index}'s healed cycle reported ${outcome.uploadErrorCode}`);
      moved +=
        outcome.pushed +
        outcome.pulled +
        outcome.blobs +
        outcome.verified +
        outcome.backfilled +
        Number(outcome.bootstrapped);
    }
    if (moved > 0) continue;
    // Settled also means nothing is owed anywhere.
    const counts = await Promise.all(devices.map((device) => device.model.handle().outboxCounts()));
    if (counts.every((c) => c.events + c.blobs + c.unverifiedEvents + c.unverifiedBlobs === 0)) break;
  }

  // ── Every file every device names, fetched and compared with what was written ──
  const expected = projectionOf(truthEvents.values());
  for (const device of devices) {
    for (const key of expected.referenced) {
      if (device.model.bytesOf(key)) continue;
      const fetched = await device.engine.fetchBlob(key).catch((error: unknown) => {
        fail(`dev-${device.index} could not fetch ${key}: ${error instanceof Error ? error.message : String(error)}`);
      });
      if (fetched !== "fetched") fail(`dev-${device.index} found ${key} absent on the backend`);
    }
  }
  // Fetching settles what it fetched: the next cycle has nothing to do.
  for (const device of devices) {
    const outcome = await device.engine.syncOnce();
    if (outcome.pushed + outcome.pulled + outcome.blobs + outcome.verified + outcome.backfilled > 0) {
      fail(`dev-${device.index} still moved after quiescence: ${JSON.stringify(outcome)}`);
    }
  }

  // A cover is whichever choice reached the backend last, whole: read by a
  // device that holds none of it. With nothing owed, no choice is left behind
  // on its device either — a lone chooser's last one is what the others see.
  if (chosenCovers.size > 0) {
    const reader = new ModelDevice("reader", () => now, undefined);
    const engine = createSyncEngine({
      store: reader.handle(),
      relay: devices[0].relay,
      masterKey: () => testMasterKey,
      observe: () => undefined,
      now: () => now,
      ...ENGINE_OPTIONS,
    });
    for (const [key, choices] of chosenCovers) {
      if (!expected.books.has(key.slice("cover:".length))) continue;
      if ((await engine.fetchBlob(key)) !== "fetched") fail(`${key} is absent on the backend`);
      const seen = blobContentDigest(reader.bytesOf(key) as Uint8Array);
      const last = [...choices.values()].map(blobContentDigest);
      if (!last.includes(seen)) fail(`${key} on the backend is no device's last choice`);
    }
  }

  // ── The end state ──
  const allIds = [...truthEvents.keys()].sort();
  for (const device of devices) {
    const model = device.model;
    const tag = `dev-${device.index}`;
    violations.push(...model.violations);
    const logIds = [...model.log.keys()].sort();
    if (JSON.stringify(logIds) !== JSON.stringify(allIds)) {
      const missing = allIds.filter((id) => !model.log.has(id));
      const extra = logIds.filter((id) => !truthEvents.has(id));
      fail(`${tag}'s log differs: missing ${missing.join(",") || "-"}; unknown ${extra.join(",") || "-"}`);
    }
    if (model.stale || model.backfillOpen) fail(`${tag} ended stale=${model.stale} backfilling=${model.backfillOpen}`);
    const reflected = [...model.reflected.keys()].sort();
    if (JSON.stringify(reflected) !== JSON.stringify(allIds)) fail(`${tag}'s projections miss events of its log`);
    for (const id of allIds) {
      // A pulled event has push bookkeeping only when the backend numbers it
      // (`insert_event_row_with_seq`); this device's own must all be confirmed.
      const state = model.syncState(id);
      const own = truthEvents.get(id)?.hlc.deviceId === model.deviceId;
      if (state !== "synced" && (own || scenario.backend === "relay" || state !== undefined)) {
        fail(`${tag} ended with ${id} ${state}`);
      }
    }
    const referenced = [...model.projection().referenced].sort();
    if (JSON.stringify(referenced) !== JSON.stringify([...expected.referenced].sort())) {
      fail(`${tag}'s projections name ${referenced.join(",")}; expected ${[...expected.referenced].join(",")}`);
    }
    for (const key of expected.referenced) {
      const bytes = model.bytesOf(key);
      const truth = truthBlobs.get(key);
      if (!bytes || !truth || blobContentDigest(bytes) !== blobContentDigest(truth)) {
        fail(`${tag}'s copy of ${key} differs from what was written`);
      }
      if (model.blobState(key) !== "synced") fail(`${tag}'s ${key} ended ${model.blobState(key)}`);
    }
  }
  if (primary) {
    // The mailbox holds every event exactly once.
    if (primary.count() !== allIds.length)
      fail(`the mailbox holds ${primary.count()} events, ${allIds.length} written`);
    const held = await primary.haveEvents(allIds);
    if (Object.keys(held).length !== allIds.length) fail("the mailbox lacks events every device holds");
    for (const device of devices) {
      if (device.model.pullCursor !== allIds.length) {
        fail(`dev-${device.index}'s cursor ${device.model.pullCursor} is not the mailbox end ${allIds.length}`);
      }
    }
    // Every file the account names is on the relay as uploaded.
    for (const key of expected.referenced) {
      if (!primary.shelf.has(key)) fail(`the relay lacks ${key}`);
    }
  }
  if (violations.length > 0) fail(`contract violations:\n${violations.join("\n")}`);
  return {
    devices: devices.length,
    events: allIds.length,
    blobs: expected.referenced.size,
    rounds,
    operationErrors,
  };
}

// ── Running many ──────────────────────────────────────────────────────────────

/** Cases, seed and length from the environment (docs/development/testing.md). */
export function modelRunSettings(defaultCases: number) {
  const numberFrom = (name: string) => {
    const raw = process.env[name];
    if (raw === undefined || raw === "") return undefined;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
    return value;
  };
  return {
    numRuns: numberFrom("SYNC_MODEL_CASES") ?? defaultCases,
    seed: numberFrom("SYNC_MODEL_SEED"),
    maxCommands: numberFrom("SYNC_MODEL_MAX_COMMANDS") ?? 60,
  };
}
