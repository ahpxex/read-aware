/**
 * The scheduler's cadence per backend: the relay runs on its own (start
 * cycle, focus pull, push-on-write, interval, live updates), a plugin
 * transport never does — only an explicit `syncNow` moves data. Runs in a
 * child process because the scheduler module binds to `window`/`document`
 * stand-ins at import. Timers are manual: a test fires exactly the ones it
 * means to, so "nothing was scheduled" and "it ran without waiting" are both
 * observable.
 */
import { afterAll, expect, spyOn, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";
import type { DomainEventDraft } from "../domain-events";
import type { SyncEngine } from "./sync-engine";

if (process.env.SYNC_CADENCE_PROOF === "1") {
  const profile = {
    syncEnabled: true,
    remoteAccountId: null as string | null,
    encryptionKeyRef: "sync.master-key",
    lastPushAt: null,
    lastPullAt: null,
  };

  // ── Manual timers ──────────────────────────────────────────────────────────
  type FakeTimer = { ms: number; run: () => void };
  const pendingTimers = new Map<number, FakeTimer>();
  let nextTimerId = 1;
  /** Every delay ever requested, for "what would it have waited" assertions. */
  const timers: number[] = [];
  /** Run (once) every pending timer whose delay matches; returns how many ran. */
  const fire = (matches: (ms: number) => boolean): number => {
    const due = [...pendingTimers].filter(([, timer]) => matches(timer.ms));
    for (const [id] of due) pendingTimers.delete(id);
    for (const [, timer] of due) timer.run();
    return due.length;
  };
  const pendingDelays = () => [...pendingTimers.values()].map((timer) => timer.ms);

  // ── Event targets ──────────────────────────────────────────────────────────
  const listenersOf = () => new Map<string, Set<() => void>>();
  const windowHandlers = listenersOf(),
    documentHandlers = listenersOf();
  const target = (handlers: Map<string, Set<() => void>>) => ({
    addEventListener(type: string, handler: () => void) {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type)?.add(handler);
    },
    removeEventListener(type: string, handler: () => void) {
      handlers.get(type)?.delete(handler);
    },
  });
  const listening = (handlers: Map<string, Set<() => void>>) =>
    [...handlers].filter(([, set]) => set.size > 0).map(([type]) => type);
  const dispatch = (handlers: Map<string, Set<() => void>>, type: string) => {
    for (const handler of [...(handlers.get(type) ?? [])]) handler();
  };
  const documentStandIn = { visibilityState: "visible" as "visible" | "hidden", ...target(documentHandlers) };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: documentStandIn });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      setTimeout(handler: () => void, ms = 0) {
        const id = nextTimerId++;
        timers.push(ms);
        pendingTimers.set(id, { ms, run: handler });
        return id;
      },
      clearTimeout(id: number | null | undefined) {
        if (typeof id === "number") pendingTimers.delete(id);
      },
      ...target(windowHandlers),
      crypto,
    },
  });
  const native = installNativeShell()
    .answer("sync_profile_get", () => ({ ...profile }))
    .answer("sync_profile_set", ({ profile: next }: { profile: Partial<typeof profile> }) => {
      Object.assign(profile, next);
      return null;
    })
    .answer("sync_adopt_account", false)
    .answer("restored_credentials_enqueue_current", null)
    .answer("set_kv", null)
    .answer("delete_kv", null)
    .answer("secret_keys", [])
    .answer("secret_set", null)
    .answer("secret_delete", null)
    // How this device names itself to the relay.
    .answer("device_identity", { name: null, platform: "macos" })
    // What a finished cycle reloads: the fonts removed elsewhere.
    .answer("user_fonts_removal_backlog", [])
    .answer("user_font_blob_backlog", [])
    .answer("restored_credentials_pending", [])
    .answer("reading_sessions_pending", [])
    .answer("library_cover_backlog", [])
    .answer("sync_outbox_counts", { events: 0, blobs: 0, unverifiedEvents: 0, unverifiedBlobs: 0 })
    .answer("local_device_get", { deviceId: "cadence", lastHlcWallMs: null, lastHlcCounter: null });
  afterAll(() => native.restore());

  // ── The doorbell socket ────────────────────────────────────────────────────
  class FakeSocket {
    static instances: FakeSocket[] = [];
    static refuse = false;
    onopen: (() => void) | null = null;
    onmessage: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    constructor(readonly url: string) {
      if (FakeSocket.refuse) throw new Error("socket refused");
      FakeSocket.instances.push(this);
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      queueMicrotask(() => this.onclose?.());
    }
  }
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: FakeSocket });
  const liveSockets = () => FakeSocket.instances.filter((socket) => !socket.closed);

  const engineModule = await import("./sync-engine");
  const dedupe = await import("../book-dedupe");
  const roaming = await import("../roaming-preferences");
  const secrets = await import("../secret-store");
  const relayModule = await import("./relay-client");
  const domainEvents = await import("../domain-events");
  const { toBase64 } = await import("../sync-envelope");
  const { transportAccountId } = await import("./transport-registry");
  const scheduler = await import("./sync-scheduler");
  const { onAppEvent } = await import("../app-events");

  // ── Engine and relay stand-ins ─────────────────────────────────────────────
  let cycles = 0;
  let pushes = 0;
  let cycleFailure: unknown = null;
  let uploadErrorCode: string | undefined;
  /** What the next cycle reports about files still queued behind its pass. */
  let moreBlobs = false;
  /** On a transport: how many full batches the queue holds, one per round. */
  let batches = 0;
  let blobsFailed = 0;
  /** While set, a cycle (or push) waits here — a cycle "in flight". */
  let gate: Promise<void> | null = null;
  /** A page of other devices' changes lands before the cycle fails. */
  let landsBeforeFailing = false;
  let engineOptions: Parameters<typeof engineModule.createSyncEngine>[0] | undefined;
  spyOn(engineModule, "createSyncEngine").mockImplementation((options) => {
    engineOptions = options;
    return stubEngine;
  });
  const stubEngine = {
    async syncOnce() {
      cycles++;
      if (gate) await gate;
      if (landsBeforeFailing) engineOptions?.onRemoteLanded?.();
      if (cycleFailure) throw cycleFailure;
      const full = batches > 0;
      if (full) batches--;
      return {
        pulled: 0,
        received: 0,
        pushed: 0,
        blobs: full ? 8 : 0,
        blobsFailed,
        verified: 0,
        backfilled: 0,
        backfillRemaining: 0,
        moreBlobs: moreBlobs || full,
        bootstrapped: false,
        uploadErrorCode,
      };
    },
    async pushOnce() {
      pushes++;
      if (gate) await gate;
      if (cycleFailure) throw cycleFailure;
      return 1;
    },
    async fetchBlob(key: string) {
      await downloads.get(key);
      return "fetched";
    },
  } as unknown as SyncEngine;
  /** Downloads in flight, by key: each waits for its own promise. */
  const downloads = new Map<string, Promise<void>>();
  const reconciled = spyOn(dedupe, "reconcileDuplicateBooks").mockResolvedValue(0);
  spyOn(roaming, "refreshRoamingPreferences").mockResolvedValue(undefined);
  // By default the ticket never settles: tests that are not about the
  // doorbell keep it out of the way.
  let ticketCalls = 0;
  let ticket: () => Promise<string> = () => new Promise<string>(() => {});
  spyOn(relayModule, "createRelayClient").mockReturnValue({
    watchTicket: () => {
      ticketCalls++;
      return ticket();
    },
  } as never);
  await secrets.hydrateSecrets();
  await secrets.setSecretAsync("sync.master-key", toBase64(new Uint8Array(32).fill(7)));

  const settle = async () => {
    for (let i = 0; i < 10; i++) await Bun.sleep(0);
  };
  const reset = () => {
    pendingTimers.clear();
    timers.length = 0;
    cycles = 0;
    pushes = 0;
    cycleFailure = null;
    landsBeforeFailing = false;
    uploadErrorCode = undefined;
    moreBlobs = false;
    batches = 0;
    blobsFailed = 0;
    gate = null;
    ticketCalls = 0;
    ticket = () => new Promise<string>(() => {});
    FakeSocket.instances = [];
    FakeSocket.refuse = false;
    documentStandIn.visibilityState = "visible";
  };
  const offline = () => Promise.reject(new TypeError("Load failed"));
  /** Retry delays of the doorbell: doubling from 1 s, capped at a minute. */
  const isWatchRetry = (ms: number) =>
    ms >= 1_000 && ms <= 60_000 && (ms === 60_000 || Number.isInteger(Math.log2(ms / 1_000)));
  const localWrite = () =>
    domainEvents.broadcastDomainEvents([
      { type: "book.sessionRecorded", payload: { bookId: "b1", ms: 1_000 } } as unknown as DomainEventDraft,
    ]);
  const startRelay = async () => {
    profile.remoteAccountId = "acct_relay";
    await secrets.setSecretAsync("sync.session", "synthetic-session");
    const dispose = scheduler.startSyncScheduler();
    await settle();
    return async () => {
      dispose();
      await secrets.deleteSecretAsync("sync.session");
    };
  };

  test("a plugin transport binds without any automatic cycle; only sync now runs one", async () => {
    reset();
    profile.remoteAccountId = transportAccountId("plugin:webdav-sync:webdav", "reader@dav.example.com/ReadAware");
    const dispose = scheduler.startSyncScheduler();
    await settle();
    try {
      const status = scheduler.getSyncStatusSnapshot();
      expect(status).toMatchObject({
        state: "idle",
        accountConnected: true,
        backend: "transport",
        transportRef: "plugin:webdav-sync:webdav",
      });
      expect(cycles).toBe(0);
      expect(listening(windowHandlers)).toEqual([]);
      expect(listening(documentHandlers)).toEqual([]);
      expect(timers).toEqual([]);
      await scheduler.syncNow();
      expect(cycles).toBe(1);
      await settle();
      // A finished manual cycle schedules nothing either.
      expect(timers).toEqual([]);
      expect(scheduler.getSyncStatusSnapshot().state).toBe("idle");
      uploadErrorCode = "sync/quota";
      await scheduler.syncNow();
      expect(scheduler.getSyncStatusSnapshot().state).toBe("error");
      expect(scheduler.getRelayUploadLimit()).toBeNull();
      // Hiding the app does not push for a transport: it has no cadence at all.
      documentStandIn.visibilityState = "hidden";
      dispatch(documentHandlers, "visibilitychange");
      localWrite();
      await settle();
      expect(pushes).toBe(0);
    } finally {
      dispose();
    }
  });

  const startTransport = async () => {
    profile.remoteAccountId = transportAccountId("plugin:webdav-sync:webdav", "reader@dav.example.com/ReadAware");
    const dispose = scheduler.startSyncScheduler();
    await settle();
    return dispose;
  };
  const minutes = (count: number) => count * 60_000;
  const serverDown = () => Object.assign(new Error("answered 503"), { code: "sync/server" });

  test("one sync now on a transport works through the whole queue, and never reads as done in between", async () => {
    reset();
    const dispose = await startTransport();
    const states: string[] = [];
    const unsubscribe = scheduler.subscribeSyncStatus(() => states.push(scheduler.getSyncStatusSnapshot().state));
    try {
      batches = 25;
      expect(await scheduler.syncNow()).toMatchObject({ blobs: 8, moreBlobs: true });
      for (let round = 0; round < 25; round++) await settle();
      // 25 full batches, and the round that finds nothing left.
      expect(cycles).toBe(26);
      expect(new Set(states.slice(0, -1))).toEqual(new Set(["syncing"]));
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({ state: "idle", lastCycle: { blobs: 200 } });
      expect(timers).toEqual([]);
    } finally {
      unsubscribe();
      dispose();
    }
  });

  test("a transport's server failing partway is asked again after growing waits, then the failure is told", async () => {
    reset();
    const dispose = await startTransport();
    try {
      batches = 2;
      gate = Promise.resolve();
      const started = scheduler.syncNow();
      await started;
      cycleFailure = serverDown();
      await settle();
      const waited: number[] = [];
      while (pendingDelays().length > 0) {
        const { state, waiting, progress } = scheduler.getSyncStatusSnapshot();
        expect({ state, progress, code: waiting?.code }).toEqual({
          state: "syncing",
          progress: null,
          code: "sync/server",
        });
        waited.push(...pendingDelays());
        fire(() => true);
        await settle();
      }
      expect(waited).toEqual([minutes(1), minutes(2), minutes(4), minutes(8), minutes(16)]);
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({
        state: "error",
        lastErrorCode: "sync/server",
        waiting: null,
        // What did get across before is not forgotten with the failure.
        lastCycle: { blobs: 8 },
      });
    } finally {
      dispose();
    }
  });

  test("something getting across starts the waits over, and a sync now takes the wait's place", async () => {
    reset();
    const dispose = await startTransport();
    try {
      batches = 1;
      await scheduler.syncNow();
      cycleFailure = serverDown();
      await settle();
      fire(() => true);
      await settle();
      expect(pendingDelays()).toEqual([minutes(2)]);

      cycleFailure = null;
      batches = 1;
      blobsFailed = 1;
      await scheduler.syncNow();
      // The next round has nothing but the file that failed: asked again soon.
      await settle();
      expect(pendingDelays()).toEqual([minutes(1)]);
      expect(scheduler.getSyncStatusSnapshot().waiting).toMatchObject({ code: null });

      blobsFailed = 0;
      fire(() => true);
      await settle();
      expect(pendingDelays()).toEqual([]);
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({ state: "idle", waiting: null });
    } finally {
      dispose();
    }
  });

  test("a refusal that would come back the same is told at once, even in the middle of a queue", async () => {
    reset();
    const dispose = await startTransport();
    try {
      batches = 1;
      await scheduler.syncNow();
      cycleFailure = Object.assign(new Error("answered 401"), { code: "sync/unauthorized" });
      await settle();
      expect(pendingDelays()).toEqual([]);
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({ state: "error", lastErrorCode: "sync/unauthorized" });
    } finally {
      dispose();
    }
  });

  test("a wait ends with its connection", async () => {
    reset();
    const dispose = await startTransport();
    batches = 1;
    await scheduler.syncNow();
    cycleFailure = serverDown();
    await settle();
    expect(pendingDelays()).toEqual([minutes(1)]);
    dispose();
    expect(pendingDelays()).toEqual([]);
    const before = cycles;
    await settle();
    expect(cycles).toBe(before);
  });

  test("quota is visible across retries, clears on recovery and cannot follow a new account", async () => {
    reset();
    profile.remoteAccountId = "acct_relay";
    uploadErrorCode = "sync/quota";
    await secrets.setSecretAsync("sync.session", "synthetic-session");
    const changes: (string | null)[] = [];
    const unsubscribe = scheduler.subscribeSyncStatus(() => {
      const limit = scheduler.getRelayUploadLimit();
      if (limit !== changes.at(-1)) changes.push(limit);
    });
    const dispose = scheduler.startSyncScheduler();
    try {
      await settle();
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({
        state: "error",
        lastErrorCode: "sync/quota",
        lastSyncAt: null,
      });
      await scheduler.syncNow();
      expect(changes).toEqual([null, "sync/quota"]);
      uploadErrorCode = undefined;
      await scheduler.syncNow();
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({ state: "idle", lastErrorCode: null });
      expect(changes).toEqual([null, "sync/quota", null]);
      cycleFailure = new relayModule.RelayError(413, "quota", "relay/event-quota-exceeded");
      await expect(scheduler.syncNow()).rejects.toThrow();
      expect(scheduler.getRelayUploadLimit()).toBe("sync/quota");
      profile.remoteAccountId = null;
      scheduler.startSyncScheduler()();
      expect(scheduler.getRelayUploadLimit()).toBeNull();
    } finally {
      unsubscribe();
      dispose();
      await secrets.deleteSecretAsync("sync.session");
    }
  });

  test("the relay keeps its automatic cadence: start cycle, focus and visibility pulls, follow-up interval", async () => {
    reset();
    const stop = await startRelay();
    try {
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({ backend: "relay", accountConnected: true });
      expect(cycles).toBe(1);
      expect(listening(windowHandlers).sort()).toEqual(["focus", "online"]);
      expect(listening(documentHandlers)).toEqual(["visibilitychange"]);
      // The safety-net poll runs whatever the focus: a minimized desktop
      // window keeps its timers, and the doorbell may be down.
      expect(pendingDelays()).toContain(5 * 60_000);
      dispatch(windowHandlers, "focus");
      fire((ms) => ms === 0);
      await settle();
      expect(cycles).toBe(2);
    } finally {
      await stop();
    }
    expect(listening(windowHandlers)).toEqual([]);
    expect(listening(documentHandlers)).toEqual([]);
  });

  test("files queued behind a full upload pass are followed at once, then the poll resumes", async () => {
    reset();
    moreBlobs = true;
    const stop = await startRelay();
    try {
      expect(cycles).toBe(1);
      // Not the five-minute poll: a new book's events wait for its file.
      expect(pendingDelays()).toContain(1_500);
      expect(pendingDelays()).not.toContain(5 * 60_000);
      fire((ms) => ms === 1_500);
      await settle();
      expect(cycles).toBe(2);
      moreBlobs = false;
      fire((ms) => ms === 1_500);
      await settle();
      expect(cycles).toBe(3);
      expect(pendingDelays()).toContain(5 * 60_000);
      expect(pendingDelays()).not.toContain(1_500);
    } finally {
      await stop();
    }
  });

  test("a sync now during a running cycle still reports that a round was already running", async () => {
    reset();
    let open!: () => void;
    gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const stop = await startRelay();
    try {
      expect(cycles).toBe(1);
      expect(await scheduler.syncNow()).toBeNull();
      open();
      await settle();
      expect(cycles).toBe(1);
    } finally {
      await stop();
    }
  });

  test("a rate-limited cycle resumes at the relay's Retry-After, not the backoff curve", async () => {
    reset();
    cycleFailure = new relayModule.RelayError(429, "slow down", "relay/rate-limited", 60_000);
    const stop = await startRelay();
    try {
      expect(cycles).toBe(1);
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({ state: "error" });
      expect(timers).toContain(60_000);
      expect(timers).not.toContain(engineModule.nextSyncDelayMs(1, { baseMs: 5 * 60_000 }));
    } finally {
      await stop();
    }
  });

  test("a failed sync says when the relay is asked again, also after a Sync now that failed too", async () => {
    reset();
    cycleFailure = new relayModule.RelayError(429, "slow down", "relay/rate-limited", 60_000);
    const before = Date.now();
    const stop = await startRelay();
    try {
      const { retryAt } = scheduler.getSyncStatusSnapshot();
      expect(retryAt).toBeGreaterThanOrEqual(before + 60_000);
      expect(retryAt).toBeLessThanOrEqual(Date.now() + 60_000);
      // The reader's own attempt does not move the one that is planned.
      await expect(scheduler.syncNow()).rejects.toBe(cycleFailure);
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({ state: "error", retryAt });
      cycleFailure = null;
      await scheduler.syncNow();
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({ state: "idle", retryAt: null });
    } finally {
      await stop();
    }
  });

  test("a doorbell that cannot get its ticket keeps retrying with a bounded backoff until it connects", async () => {
    reset();
    // Woken without Wi-Fi: the ticket and the cycles both fail.
    ticket = offline;
    cycleFailure = new TypeError("Load failed");
    const stop = await startRelay();
    try {
      expect(ticketCalls).toBe(1);
      const delays: number[] = [];
      for (let attempt = 0; attempt < 9; attempt++) {
        const retry = pendingDelays().filter(isWatchRetry);
        expect(retry).toHaveLength(1);
        delays.push(retry[0]);
        fire(isWatchRetry);
        await settle();
      }
      expect(ticketCalls).toBe(10);
      // Doubling from a second, then steady at the one-minute cap — never given up.
      expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
      ticket = async () => "ticket-1";
      fire(isWatchRetry);
      await settle();
      expect(liveSockets()).toHaveLength(1);
      const before = cycles;
      cycleFailure = null;
      liveSockets()[0].onopen?.();
      await settle();
      // Connecting catches up on whatever rang while the socket was down.
      expect(cycles).toBe(before + 1);
      // A later drop starts again from the short delay.
      liveSockets()[0].close();
      await settle();
      expect(pendingDelays().filter(isWatchRetry)).toEqual([1_000]);
    } finally {
      await stop();
    }
  });

  test("a socket the WebSocket constructor refuses is retried as well", async () => {
    reset();
    ticket = async () => "ticket-1";
    FakeSocket.refuse = true;
    const stop = await startRelay();
    try {
      // Refused, and refused again when the start cycle proved the relay
      // reachable; the next attempt waits on the backoff.
      expect(ticketCalls).toBe(2);
      expect(pendingDelays().filter(isWatchRetry)).toEqual([2_000]);
      FakeSocket.refuse = false;
      fire(isWatchRetry);
      await settle();
      expect(ticketCalls).toBe(3);
      expect(liveSockets()).toHaveLength(1);
    } finally {
      await stop();
    }
  });

  test("a relay without live updates is polled, not asked for a ticket again and again", async () => {
    reset();
    ticket = () => Promise.reject(new relayModule.RelayError(404, "Not Found"));
    const stop = await startRelay();
    try {
      expect(ticketCalls).toBe(1);
      expect(pendingDelays().filter(isWatchRetry)).toEqual([]);
      expect(pendingDelays()).toContain(5 * 60_000);
    } finally {
      await stop();
    }
  });

  test("a session refused outside the cycles signs the whole connection out at once", async () => {
    reset();
    ticket = async () => "ticket-1";
    const stop = await startRelay();
    try {
      const refused = new relayModule.RelayError(401, "authentication required");
      const generation = scheduler.getSyncConnectionGeneration();
      expect(liveSockets()).toHaveLength(1);
      // Another cause, or a former connection's refusal, says nothing about this session.
      scheduler.noteRelayFailure(new TypeError("Load failed"), generation);
      scheduler.noteRelayFailure(new relayModule.RelayError(500, "down"), generation);
      scheduler.noteRelayFailure(refused, generation - 1);
      expect(scheduler.getSyncStatusSnapshot().state).toBe("idle");

      scheduler.noteRelayFailure(refused, generation);
      expect(scheduler.getSyncStatusSnapshot().state).toBe("unauthenticated");
      // Dormant: the doorbell is closed, and nothing is left to ask the relay again.
      expect(liveSockets()).toHaveLength(0);
      const before = cycles;
      fire(() => true);
      await settle();
      expect([cycles, ticketCalls]).toEqual([before, 1]);
    } finally {
      await stop();
    }
  });

  test("regained connectivity syncs and reconnects at once instead of waiting out a backoff", async () => {
    reset();
    ticket = offline;
    cycleFailure = new TypeError("Load failed");
    const stop = await startRelay();
    try {
      for (let attempt = 0; attempt < 6; attempt++) {
        fire(isWatchRetry);
        await settle();
      }
      // The failed start cycle waits ten minutes; the doorbell a minute.
      expect(pendingDelays()).toContain(engineModule.nextSyncDelayMs(1, { baseMs: 5 * 60_000 }));
      expect(pendingDelays().filter(isWatchRetry)).toEqual([60_000]);
      const calls = ticketCalls;
      const before = cycles;
      cycleFailure = null;
      ticket = async () => "ticket-1";
      dispatch(windowHandlers, "online");
      fire((ms) => ms === 0);
      await settle();
      expect(ticketCalls).toBe(calls + 1);
      expect(liveSockets()).toHaveLength(1);
      expect(cycles).toBe(before + 1);
      expect(scheduler.getSyncStatusSnapshot().state).toBe("idle");
      expect(pendingDelays()).toContain(5 * 60_000);
    } finally {
      await stop();
    }
  });

  test("a successful cycle brings back a doorbell that is waiting out its backoff", async () => {
    reset();
    ticket = offline;
    const stop = await startRelay();
    try {
      for (let attempt = 0; attempt < 6; attempt++) {
        fire(isWatchRetry);
        await settle();
      }
      expect(pendingDelays().filter(isWatchRetry)).toEqual([60_000]);
      ticket = async () => "ticket-1";
      // The periodic poll succeeds: the relay is reachable again.
      fire((ms) => ms === 5 * 60_000);
      await settle();
      expect(liveSockets()).toHaveLength(1);
      expect(pendingDelays().filter(isWatchRetry)).toEqual([]);
    } finally {
      await stop();
    }
  });

  test("waking from sleep syncs and replaces the socket that slept", async () => {
    reset();
    ticket = async () => "ticket-1";
    const wall = spyOn(Date, "now");
    const monotonic = spyOn(performance, "now");
    let wallMs = 1_000_000_000;
    let monoMs = 5_000;
    wall.mockImplementation(() => wallMs);
    monotonic.mockImplementation(() => monoMs);
    const stop = await startRelay();
    try {
      const slept = liveSockets()[0];
      slept.onopen?.();
      await settle();
      const before = cycles;
      // Fifteen seconds of uptime, but an hour on the wall clock: the
      // machine slept. The monotonic clock stops while it does.
      wallMs += 60 * 60_000;
      monoMs += 15_000;
      expect(fire((ms) => ms === 15_000)).toBe(1);
      fire((ms) => ms === 0);
      await settle();
      expect(slept.closed).toBe(true);
      expect(liveSockets()).toHaveLength(1);
      expect(liveSockets()[0]).not.toBe(slept);
      expect(cycles).toBe(before + 1);
      // Time that passes on both clocks (throttled timers, a long task) is not sleep.
      wallMs += 5 * 60_000;
      monoMs += 5 * 60_000;
      const sockets = FakeSocket.instances.length;
      fire((ms) => ms === 15_000);
      fire((ms) => ms === 0);
      await settle();
      expect(FakeSocket.instances.length).toBe(sockets);
    } finally {
      wall.mockRestore();
      monotonic.mockRestore();
      await stop();
    }
  });

  test("hiding the app pushes local writes at once, including one committed after the hide", async () => {
    reset();
    const stop = await startRelay();
    try {
      // A page turned, then the phone locked before the push debounce ran.
      localWrite();
      expect(pendingDelays()).toContain(3_000);
      documentStandIn.visibilityState = "hidden";
      dispatch(documentHandlers, "visibilitychange");
      await settle();
      expect(pushes).toBe(1);
      expect(pendingDelays()).not.toContain(3_000);
      // The reading session closes on the same hide; its event lands after.
      localWrite();
      await settle();
      expect(pushes).toBe(2);
      expect(pendingDelays()).not.toContain(3_000);
      // Back in the foreground, writes are debounced again.
      documentStandIn.visibilityState = "visible";
      dispatch(documentHandlers, "visibilitychange");
      localWrite();
      expect(pendingDelays()).toContain(3_000);
    } finally {
      await stop();
    }
  });

  test("events the store made of a plugin's synced documents are sent like any local write", async () => {
    reset();
    const stop = await startRelay();
    try {
      expect(pendingDelays()).not.toContain(3_000);
      domainEvents.followStoreEvents(null);
      expect(pendingDelays()).not.toContain(3_000);
      domainEvents.followStoreEvents({ wallMs: 1_700_000_000_000, counter: 0, deviceId: "this-device" });
      expect(pendingDelays()).toContain(3_000);
    } finally {
      await stop();
    }
  });

  test("a write committed while a push is in flight is pushed right after it, not left for the next poll", async () => {
    reset();
    const stop = await startRelay();
    try {
      let open!: () => void;
      gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      documentStandIn.visibilityState = "hidden";
      dispatch(documentHandlers, "visibilitychange");
      await settle();
      expect(pushes).toBe(1);
      localWrite();
      localWrite();
      await settle();
      expect(pushes).toBe(1);
      gate = null;
      open();
      await settle();
      // Both writes ride one follow-up push.
      expect(pushes).toBe(2);
    } finally {
      await stop();
    }
  });

  test("a poll that comes due during a background push still runs a full cycle and keeps the cadence", async () => {
    reset();
    const stop = await startRelay();
    try {
      let open!: () => void;
      gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      documentStandIn.visibilityState = "hidden";
      dispatch(documentHandlers, "visibilitychange");
      await settle();
      expect(pushes).toBe(1);
      const before = cycles;
      // The push only sent events; it cannot stand in for the poll.
      fire((ms) => ms === 5 * 60_000);
      gate = null;
      open();
      await settle();
      expect(cycles).toBe(before + 1);
      expect(pendingDelays()).toContain(5 * 60_000);
    } finally {
      await stop();
    }
  });

  test("a local write during a running cycle gets a follow-up cycle once that cycle ends", async () => {
    reset();
    let open!: () => void;
    gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const stop = await startRelay();
    try {
      expect(cycles).toBe(1);
      localWrite();
      fire((ms) => ms === 3_000);
      await settle();
      expect(cycles).toBe(1);
      // A focus pull during the same cycle is satisfied by it — no extra round.
      dispatch(windowHandlers, "focus");
      fire((ms) => ms === 0);
      gate = null;
      open();
      await settle();
      expect(cycles).toBe(2);
    } finally {
      await stop();
    }
  });

  // ── What the indicator says when things overlap (specs/sync/status.qnt) ──────

  const pending = () => {
    const gateway = Promise.withResolvers<void>();
    return { promise: gateway.promise, open: () => gateway.resolve() };
  };
  const shown = () => scheduler.getSyncStatusSnapshot().state;

  test("a download that outlasts a failed cycle gives the indicator back to the failure", async () => {
    reset();
    const stop = await startRelay();
    const file = pending();
    downloads.set("bookfile:b1", file.promise);
    try {
      const download = scheduler.fetchRemoteBlob("bookfile:b1");
      await settle();
      expect(shown()).toBe("syncing");
      cycleFailure = new TypeError("Load failed");
      await expect(scheduler.syncNow()).rejects.toThrow("Load failed");
      file.open();
      await download;
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({ state: "error", lastErrorCode: "sync/network" });
    } finally {
      file.open();
      downloads.clear();
      await stop();
    }
  });

  test("the last of two downloads puts the indicator out, whichever began first", async () => {
    reset();
    const stop = await startRelay();
    const first = pending(),
      second = pending();
    downloads.set("cover:b1", first.promise).set("cover:b2", second.promise);
    try {
      const one = scheduler.fetchRemoteBlob("cover:b1");
      await settle();
      const two = scheduler.fetchRemoteBlob("cover:b2");
      await settle();
      first.open();
      await one;
      expect(shown()).toBe("syncing");
      second.open();
      await two;
      expect(shown()).toBe("idle");
    } finally {
      first.open();
      second.open();
      downloads.clear();
      await stop();
    }
  });

  test("a download that ends during a cycle leaves the cycle its progress", async () => {
    reset();
    const stop = await startRelay();
    const cycle = pending(),
      file = pending();
    downloads.set("cover:b1", file.promise);
    try {
      gate = cycle.promise;
      const sync = scheduler.syncNow();
      await settle();
      const download = scheduler.fetchRemoteBlob("cover:b1");
      await settle();
      file.open();
      await download;
      const progress = { ...scheduler.getSyncStatusSnapshot().progress!, pulled: 7 };
      engineOptions?.onProgress?.(progress);
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({ state: "syncing", progress: { pulled: 7 } });
      cycle.open();
      await sync;
      expect(shown()).toBe("idle");
    } finally {
      cycle.open();
      file.open();
      downloads.clear();
      await stop();
    }
  });

  test("what still ran at sign-out says nothing afterwards", async () => {
    reset();
    const stop = await startRelay();
    const cycle = pending(),
      file = pending();
    downloads.set("cover:b1", file.promise);
    try {
      gate = cycle.promise;
      cycleFailure = new relayModule.RelayError(401, "authentication required");
      const sync = scheduler.syncNow().catch((error: unknown) => error);
      const download = scheduler.fetchRemoteBlob("cover:b1");
      await settle();
      const old = engineOptions;
      await scheduler.disconnectSync();
      expect(shown()).toBe("disabled");
      old?.onProgress?.({ ...scheduler.getSyncStatusSnapshot().progress!, pulled: 1 });
      expect(shown()).toBe("disabled");
      cycle.open();
      file.open();
      expect(await sync).toMatchObject({ name: "SyncConnectionEndedError" });
      await download;
      await settle();
      expect(scheduler.getSyncStatusSnapshot()).toMatchObject({ state: "disabled", lastErrorCode: null });
    } finally {
      cycle.open();
      file.open();
      downloads.clear();
      Object.assign(profile, { syncEnabled: true, encryptionKeyRef: "sync.master-key" });
      await secrets.setSecretAsync("sync.master-key", toBase64(new Uint8Array(32).fill(7)));
      await stop();
    }
  });

  test("a cycle that was only starting at sign-out does not light the indicator again", async () => {
    reset();
    const stop = await startRelay();
    const counts = pending();
    const none = { events: 0, blobs: 0, unverifiedEvents: 0, unverifiedBlobs: 0 };
    native.answer("sync_outbox_counts", () => counts.promise.then(() => none));
    try {
      const sync = scheduler.syncNow().catch((error: unknown) => error);
      await settle();
      await scheduler.disconnectSync();
      counts.open();
      expect(await sync).toMatchObject({ name: "SyncConnectionEndedError" });
      await settle();
      expect(shown()).toBe("disabled");
    } finally {
      counts.open();
      native.answer("sync_outbox_counts", none);
      Object.assign(profile, { syncEnabled: true, encryptionKeyRef: "sync.master-key" });
      await secrets.setSecretAsync("sync.master-key", toBase64(new Uint8Array(32).fill(7)));
      await stop();
    }
  });

  // ── Another account while a cycle runs (specs/sync/connection.qnt) ──────────

  test("signing in to another account ends the running cycle before a credential changes", async () => {
    reset();
    const stop = await startRelay();
    const cycle = pending(),
      write = pending();
    const setSecret = (args: { key: string }) => {
      stored.push(`secret:${args.key} (sync ${profile.syncEnabled ? "on" : "off"})`);
      return null;
    };
    const stored: string[] = [];
    try {
      gate = cycle.promise;
      const sync = scheduler.syncNow().catch((error: unknown) => error);
      await settle();
      const old = engineOptions!;
      // A store call of the old cycle is under way: the change waits for it.
      native.answer("sync_mark_events_pushed", () => write.promise.then(() => stored.push("marked") && null));
      const marking = old.store.markEventsPushed([["e1", 1]]);
      native.answer("secret_set", setSecret);
      const change = scheduler.persistConnection({
        session: "session-b",
        accountId: "acct_b",
        masterKeyBase64: toBase64(new Uint8Array(32).fill(8)),
      });
      await settle();
      expect(stored).toEqual([]);
      // Nothing of the old cycle runs any more: no key, no store.
      expect(() => old.masterKey()).toThrow("has ended");
      await expect(old.store.eventsCursor()).rejects.toThrow("has ended");
      write.open();
      await marking;
      const before = cycles;
      gate = null;
      await change;
      expect(stored).toEqual(["marked", "secret:sync.session (sync off)", "secret:sync.master-key (sync off)"]);
      expect(profile).toMatchObject({ syncEnabled: true, remoteAccountId: "acct_b" });
      cycle.open();
      await sync;
      await settle();
      // The new account gets a cycle of its own, on an engine of its own.
      expect(cycles).toBe(before + 1);
      expect(engineOptions).not.toBe(old);
      expect(engineOptions!.masterKey()).toEqual(new Uint8Array(32).fill(8));
    } finally {
      write.open();
      cycle.open();
      native.answer("secret_set", null);
      await secrets.setSecretAsync("sync.master-key", toBase64(new Uint8Array(32).fill(7)));
      await stop();
    }
  });

  test("a change of account that fails half-way leaves sync off", async () => {
    reset();
    const stop = await startRelay();
    try {
      native.answer("secret_set", ({ key }: { key: string }) => {
        if (key === "sync.master-key") throw { code: "fs/permission", message: "the keychain refused" };
        return null;
      });
      await expect(
        scheduler.persistConnection({
          session: "session-b",
          accountId: "acct_b",
          masterKeyBase64: toBase64(new Uint8Array(32).fill(8)),
        }),
      ).rejects.toThrow("the keychain refused");
      await settle();
      const before = cycles;
      fire(() => true);
      await settle();
      expect(cycles).toBe(before);
      expect(shown()).toBe("disabled");
      expect(profile.syncEnabled).toBe(false);
    } finally {
      native.answer("secret_set", null);
      profile.syncEnabled = true;
      await stop();
    }
  });

  test("a cycle that fails after other devices' changes landed still tells the shelf to re-read", async () => {
    reset();
    const shelf: string[] = [];
    const stopListening = onAppEvent("library-changed", () => shelf.push("library-changed"));
    const stop = await startRelay();
    try {
      await settle();
      shelf.length = 0;
      reconciled.mockClear();
      // A page applied, then a later one fails: the next cycle has nothing
      // left to pull for it, so this one must say so.
      landsBeforeFailing = true;
      cycleFailure = new TypeError("Load failed");
      await expect(scheduler.syncNow()).rejects.toThrow("Load failed");
      expect(reconciled).toHaveBeenCalledTimes(1);
      expect(shelf).toEqual(["library-changed"]);
      expect(scheduler.getSyncStatusSnapshot().state).toBe("error");
      // A failure before anything landed tells nothing.
      landsBeforeFailing = false;
      await expect(scheduler.syncNow()).rejects.toThrow("Load failed");
      expect(shelf).toEqual(["library-changed"]);
    } finally {
      stopListening();
      await stop();
    }
  });
} else {
  test("isolated sync cadence contract", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, SYNC_CADENCE_PROOF: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("32 pass");
  });
}
