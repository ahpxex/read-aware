import { actorFromEvent, causalActor, ObservationCauses, stampEventCause, type DomainActor } from "../domain-actor";
/**
 * The sync scheduler: owns the singleton engine and its cadence. Started once
 * at boot (App.tsx); the settings panel talks to the same singleton for
 * "sync now", connect/disconnect restarts, and status display.
 *
 * Cadence (relay): pull-push cycle on start, then every PULL_INTERVAL_MS
 * whether or not the window has focus — a minimized desktop window keeps its
 * timers and stays current; a backgrounded mobile webview pauses them, which
 * is why becoming visible syncs at once. A commit broadcast nudges a cycle
 * after a short debounce. A cycle that left bounded work owed (a backfill,
 * a full file pass) is followed within FOLLOW_UP_MS. Failures back off
 * exponentially (nextSyncDelayMs) instead of hammering the relay.
 *
 * Live updates: a doorbell WebSocket rings on every remote append, so the
 * interval is only the safety net. While sync is on, a doorbell that is down
 * keeps reconnecting with a bounded backoff (WATCH_RETRY_*). Signs that the
 * device is back — `online`, focus, becoming visible, waking from sleep
 * (wake-detector.ts), a cycle that just reached the relay — sync and
 * reconnect at once instead of waiting out either backoff.
 *
 * Going to the background: becoming hidden pushes the outbox at once, and
 * every local write while hidden pushes without the debounce — the reader
 * closes its session on the same hide, and its event (the last page turned)
 * must leave the phone before the OS suspends the app. Only the push half
 * runs: verifying, pulling and uploading files cannot finish in the seconds a
 * mobile OS leaves (see onVisibilityChange).
 *
 * One cycle runs at a time. A request that carries news — a local write, a
 * doorbell ring — while one runs gets exactly one follow-up after it (the
 * running cycle may have passed the point that would have seen it); a plain
 * catch-up request (focus, interval, wake) is satisfied by the running one.
 *
 * Cadence (plugin transport): none. A transport is dumb storage the user
 * pointed us at — a WebDAV folder on a rate-limited provider, typically — so
 * the scheduler only binds the connection and reports status; every sync is
 * an explicit "sync now" (settings, Agent). No interval, no focus pull, no
 * push-on-write. That one sync works through the whole outbox, cycle after
 * cycle, and waits when the server stops answering partway (sync-run.ts).
 */
import { flushRestoredCredentialPublications } from "../restored-credential-publication";
import {
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_NETWORK,
  ERR_SYNC_QUOTA,
  ERR_SYNC_RECORD_QUOTA,
  ERR_SYNC_REQUEST_TOO_LARGE,
  type OperationCondition,
} from "@read-aware/core";
import { invoke } from "../ipc";
import { isTauri } from "../environment";
import { emitAppEvent, onAppEvent } from "../app-events";
import { hydrateMissingCovers, stopCoverHydration } from "./cover-hydrator";
import { hydrateMissingFonts, stopFontHydration } from "./font-hydrator";
import { reconcileDuplicateBooks } from "../book-dedupe";
import { localDeviceId, observeRemoteHlcStamps, onDomainEventBroadcast } from "../domain-events";
import { localKV, flushLocalKV } from "../local-store";
import { durableWrites } from "../write-settlement";
import { SyncWorkGate } from "./sync-work-gate";
import { createLogger } from "../logger";
import { refreshRoamingPreferences, republishRoamingSecrets } from "../roaming-preferences";
import { afterSecretWrites, deleteSecretAsync, getSecret, setSecretAsync } from "../secret-store";
import { fromBase64 } from "../sync-envelope";
import { classifySyncError } from "./classify-sync-error";
import { createRelayClient, RelayError, RelayMisdirectedError, type RelayClient } from "./relay-client";
import { ConnectionLease, SyncConnectionEndedError } from "./connection-lease";
import { createDevicePresence, forgetDevicesMoment, oweDevicesMoment } from "./device-presence";
import { forgetKnownDevices } from "./known-devices";
import {
  createSyncEngine,
  freshProgress,
  nextSyncDelayMs,
  type SyncCycleOutcome,
  type SyncCycleProgress,
  type SyncEngine,
} from "./sync-engine";
import { owesMore, SyncRun, type RunStep } from "./sync-run";
import { adoptSyncAccount, createIpcSyncStore, getSyncProfile, setSyncProfile } from "./sync-store";
import {
  findSyncTransport,
  onSyncTransportsChanged,
  parseTransportAccountId,
  transportAccountId,
} from "./transport-registry";
import { createTransportFeedRelay, type TransportFeedJournal } from "./transport-feed";
import { TransportSessionCache } from "./transport-session-cache";
import { resolveRelayUrl } from "./relay-url";
import { lastSuccessfulSyncAt } from "./sync-status";
import { watchForWake } from "./wake-detector";

export { DEFAULT_RELAY_URL } from "./relay-url";

const log = createLogger("sync");

/** Dev override (localKV): point the client at `wrangler dev`. */
const RELAY_URL_KV_KEY = "read-aware-sync-relay-url";

const PULL_INTERVAL_MS = 5 * 60_000;
const PUSH_DEBOUNCE_MS = 3_000;
/** Doorbell reconnects: doubling from a second, then steady at a minute. */
const WATCH_RETRY_BASE_MS = 1_000;
const WATCH_RETRY_MAX_MS = 60_000;
/** A relay that answers the ticket request with one of these predates (or
 *  was deployed without) live updates: retrying cannot help, polling does. */
const WATCH_UNSUPPORTED_STATUSES = new Set([404, 405, 501]);

export function relayBaseUrl(): string {
  return resolveRelayUrl(localKV.getItem(RELAY_URL_KV_KEY));
}

// ── Status (subscribable snapshot for useSyncExternalStore) ──────────────────

export type SyncStatusSnapshot = {
  /**
   * `unauthenticated`: credentials exist locally but the relay rejected the
   * session (401). Unlike `error` it is terminal — no retry heals a dead
   * session — so the scheduler goes dormant until a reconnect restarts it.
   */
  state: "disabled" | "idle" | "syncing" | "error" | "unauthenticated";
  /** The local profile and both credentials identify a connected account. */
  accountConnected: boolean;
  /** Which remote the scheduler is bound to: the first-party relay, a
   *  plugin-provided transport, or nothing (disconnected). */
  backend: "relay" | "transport" | null;
  /** Registry ref (`plugin:<id>:<transport>`) when `backend === "transport"`
   *  — the UI resolves it to the transport's label. */
  transportRef: string | null;
  lastSyncAt: number | null;
  /** Stable code for the last failure (classify-sync-error); raw text is log-only. */
  lastErrorCode: string | null;
  /** Live counters while `state === "syncing"`, null otherwise. */
  progress: SyncCycleProgress | null;
  /**
   * The run is interrupted, and goes on by itself at `until`: the server failed
   * it with `code`, or (null) only some files did not get across. The state
   * stays "syncing", since the run is not over; Sync now asks again at once.
   * Null when nothing waits.
   */
  waiting: { until: number; code: string | null } | null;
  /**
   * When a relay sync that failed is tried again by itself. Null while nothing
   * has failed, and after a failure on a transport, which waits for Sync now.
   */
  retryAt: number | null;
  /**
   * Outbox size measured at cycle start — the denominators that turn the live
   * counters into a fraction. Pull has no denominator (the relay never says
   * how much is left), so pull renders indeterminate.
   */
  cycleTotals: { events: number; blobs: number } | null;
  /** What the last sync moved, all its rounds together (for the detail surfaces).
   *  `pulled` counts what other devices wrote: this device's own changes
   *  coming back with the pull are not something it received. */
  lastCycle: { pulled: number; pushed: number; blobs: number; backfilled?: number } | null;
  /** Pre-frontier events still to backfill behind a snapshot bootstrap;
   *  0 once the log is complete (also 0 when no bootstrap happened). */
  backfillRemaining: number;
};

let status: SyncStatusSnapshot = stampEventCause({
  state: "disabled",
  accountConnected: false,
  backend: null,
  transportRef: null,
  lastSyncAt: null,
  lastErrorCode: null,
  progress: null,
  waiting: null,
  retryAt: null,
  cycleTotals: null,
  lastCycle: null,
  backfillRemaining: 0,
});
const statusListeners = new Set<(source: object) => void>();

export const getSyncStatusSnapshot = (): SyncStatusSnapshot => status;
/** Keep the same notice through progress ticks and retries. Plugin storage
 * has its own limits and cannot be fixed by upgrading a ReadAware plan. */
export function getRelayUploadLimit() {
  if (!status.accountConnected || status.backend !== "relay") return null;
  const code = status.progress?.uploadErrorCode ?? status.lastErrorCode;
  return code === ERR_SYNC_QUOTA ||
    code === ERR_SYNC_RECORD_QUOTA ||
    code === ERR_SYNC_FILE_TOO_LARGE ||
    code === ERR_SYNC_REQUEST_TOO_LARGE
    ? code
    : null;
}

export function subscribeSyncStatus(listener: (source: object) => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}
function setStatus(next: Partial<SyncStatusSnapshot>, origin: DomainActor = "system"): void {
  status = stampEventCause({ ...status, ...next }, origin);
  const source = status;
  for (const listener of [...statusListeners]) listener(source);
}

/**
 * What the indicator says once nothing runs: how the last cycle of this
 * connection ended, or that there is none. Cycles and downloads run side by
 * side and end in any order, so a download gives the indicator back to this,
 * not to what it found when it began (specs/sync/status.qnt).
 */
let settledState: SyncStatusSnapshot["state"] = "disabled";
function settleStatus(
  next: Partial<SyncStatusSnapshot> & Pick<SyncStatusSnapshot, "state">,
  origin?: DomainActor,
): void {
  settledState = next.state;
  setStatus({ waiting: null, retryAt: null, ...next }, origin);
}

// ── The singleton engine ─────────────────────────────────────────────────────

export function syncRelayClient(): RelayClient {
  return createRelayClient({
    baseUrl: relayBaseUrl(),
    session: () => getSecret("sync.session") || null,
  });
}

// ── Plugin-transport backend plumbing ────────────────────────────────────────

/** Journal for the transport feed (see transport-feed.ts) — device-local
 *  bookkeeping, wiped with the rest of the KV by "Delete all data". */
const TRANSPORT_JOURNAL_KV_KEY = "read-aware-sync-transport-journal";

const transportJournalStore = {
  load(): TransportFeedJournal | null {
    const raw = localKV.getItem(TRANSPORT_JOURNAL_KV_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as TransportFeedJournal;
      return typeof parsed?.endpointId === "string" && Array.isArray(parsed.devices) && Array.isArray(parsed.order)
        ? parsed
        : null;
    } catch {
      // Corrupt bookkeeping heals by re-listing + idempotent re-apply.
      return null;
    }
  },
  // Durable before the feed hands out positions that rely on it (a batch it
  // could not read stays owed only through this record).
  save(journal: TransportFeedJournal): Promise<void> {
    return localKV.setItemAsync(TRANSPORT_JOURNAL_KV_KEY, JSON.stringify(journal));
  },
};

const newTransportSessions = () =>
  new TransportSessionCache(findSyncTransport, (error) => log.warn("Transport session cleanup failed", error));
let transportSessions = newTransportSessions();
onSyncTransportsChanged(() => transportSessions.refresh());

let engine: SyncEngine | null = null;
/** The hold of everything that runs on the connection there is now. */
let connectionLease = new ConnectionLease();
/** A change of connection under way; no engine is built until it is complete. */
let connectionChange: Promise<void> | null = null;

/** The cycle and the downloads the indicator narrates, in the order they
 *  began. The engine has one set of counters for all of them. */
type NarratedWork = { lease: ConnectionLease; origin: DomainActor };
const narrated: NarratedWork[] = [];
/** The rounds of the sync under way, taken together. */
let syncRun = new SyncRun();
/** The running cycle's note that other devices' changes reached this device. */
let landedSink: (() => void) | undefined;

function narrate(origin: DomainActor): NarratedWork {
  const work = { lease: connectionLease, origin };
  narrated.push(work);
  return work;
}

/** Whether anything the indicator narrates still runs on this connection. */
function endNarration(work: NarratedWork): boolean {
  narrated.splice(narrated.indexOf(work), 1);
  return narrated.some(({ lease }) => lease === connectionLease);
}

/** Every page, batch and file part lands in the status snapshot, which is what
 *  the header indicator and the Data & Sync panel subscribe to. */
function showProgress(lease: ConnectionLease, progress: SyncCycleProgress): void {
  if (lease.ended) return;
  const work = narrated.findLast((candidate) => candidate.lease === lease);
  // The background flush is quiet: nothing narrates it.
  if (!work) return;
  // A download on its own has no queue: the pass counters it reports are the
  // last cycle's.
  const shown = runningCycle?.full
    ? syncRun.show(progress, status.cycleTotals?.blobs ?? null)
    : { ...progress, blobsDone: 0, blobsTotal: 0 };
  setStatus({ state: "syncing", progress: shown }, work.origin);
}

/** End what runs on the current connection: its engine sends and stores nothing
 *  more. Resolves once the store calls it had under way are done. */
function endConnection(): Promise<void> {
  const ended = connectionLease;
  connectionLease = new ConnectionLease();
  engine = null;
  syncRun = new SyncRun();
  transportSessions.stop();
  transportSessions = newTransportSessions();
  return ended.end();
}

/** The engine of the connection `lease` holds; refused once that has ended. */
async function resolveEngine(lease: ConnectionLease = connectionLease): Promise<SyncEngine> {
  while (connectionChange) await connectionChange;
  if (lease.ended) throw new SyncConnectionEndedError();
  if (engine) return engine;
  const sessions = transportSessions;
  const profile = await getSyncProfile();
  const connection = parseTransportAccountId(profile.remoteAccountId);
  const relay = connection
    ? createTransportFeedRelay({
        session: () => sessions.get(connection),
        deviceId: await localDeviceId(),
        endpointId: connection.endpointId,
        store: {
          load: transportJournalStore.load,
          save: (journal) => lease.run(() => transportJournalStore.save(journal)),
        },
      })
    : createRelayClient({
        baseUrl: relayBaseUrl(),
        session: () => lease.read(() => getSecret("sync.session") || null),
      });
  if (lease.ended) throw new SyncConnectionEndedError();
  engine ??= createSyncEngine({
    store: lease.guard(createIpcSyncStore()),
    relay,
    masterKey: () => {
      const b64 = lease.read(() => getSecret("sync.master-key"));
      return b64 ? fromBase64(b64) : null;
    },
    observe: observeRemoteHlcStamps,
    onProgress: (progress) => showProgress(lease, progress),
    onRemoteLanded: () => landedSink?.(),
  });
  return engine;
}

/** 401 = the relay no longer knows this session; nothing but a re-login helps. */
const isAuthRejection = (error: unknown): boolean => error instanceof RelayError && error.status === 401;

const syncWork = new SyncWorkGate();

/** How soon the next cycle runs while work a cycle bounds is still owed: a
 *  bootstrap's backfill, or files queued behind a full upload pass. */
const FOLLOW_UP_MS = 1_500;

/**
 * `full`: the whole cycle (verify, pull, files, push, backfill, checkpoint).
 * `push`: only the outbox's events — what a backgrounding app can still send.
 */
type CycleKind = "full" | "push";
type CycleRequest = { isCurrent: () => boolean; origin: DomainActor; kind: CycleKind };
/** null: no request was still current when the run was admitted. */
type CycleRun = { kind: CycleKind; outcome: SyncCycleOutcome; next: RunStep } | null;
/**
 * What a request does when a cycle is already running:
 * - `follow-up`: it carries news the running cycle may already have passed
 *   (a write after its push read the outbox, a ring after its pull), so it
 *   gets one more run once that cycle ends — shared by every such request.
 * - `join`: a catch-up the running cycle satisfies; it shares that cycle's
 *   result. A full request does not settle for a push-only run: it follows
 *   up instead, as it does when a follow-up is already queued.
 * - `skip`: resolve null at once — "a round was already running".
 */
type WhenBusy = "follow-up" | "join" | "skip";

/** The admitted cycle that is running now (a backup cannot start meanwhile). */
let runningCycle: { promise: Promise<CycleRun>; full: boolean } | null = null;
let followUp: { requests: CycleRequest[]; promise: Promise<CycleRun>; start: () => void } | null = null;

/**
 * Request a cycle. Every decision is made at admission (SyncWorkGate), not at
 * request time: a request made while a backup holds sync work is admitted
 * after it, against whatever is running then. `onAdmitted` receives the run
 * the request ended up sharing, so a caller can tell runs apart from repeats.
 * The returned promise settles with that run, which keeps admitted work —
 * follow-ups included — visible to a backup draining it.
 */
function runCycle(
  request: CycleRequest,
  whenBusy: WhenBusy,
  onAdmitted?: (run: Promise<CycleRun>) => void,
): Promise<CycleRun> {
  return syncWork.run(() => {
    const run = admitCycle(request, whenBusy);
    onAdmitted?.(run);
    return run;
  });
}

function admitCycle(request: CycleRequest, whenBusy: WhenBusy): Promise<CycleRun> {
  if (!runningCycle) return beginCycle([request]);
  if (whenBusy === "skip") return Promise.resolve(null);
  if (whenBusy === "join" && !followUp && (runningCycle.full || request.kind === "push")) return runningCycle.promise;
  if (!followUp) {
    const requests: CycleRequest[] = [];
    let start!: () => void;
    const promise = new Promise<CycleRun>((resolve, reject) => {
      start = () => {
        // Settles the follow-up's own promise, where its requesters observe it.
        void beginCycle(requests).then(resolve, reject);
      };
    });
    followUp = { requests, promise, start };
  }
  followUp.requests.push(request);
  return followUp.promise;
}

function beginCycle(requests: CycleRequest[]): Promise<CycleRun> {
  // Serve only requests still current (a follow-up may outlive its scheduler).
  const live = requests.filter((request) => request.isCurrent());
  if (live.length === 0) return Promise.resolve(null);
  // A full cycle pushes too, so one full request makes the merged run full.
  const kind: CycleKind = live.some((request) => request.kind === "full") ? "full" : "push";
  const origin = live[0].origin;
  const promise = (async (): Promise<CycleRun> =>
    kind === "full"
      ? { kind, ...(await runAcceptedCycle(origin)) }
      : { kind, outcome: await runAcceptedPush(), next: "done" })();
  runningCycle = { promise, full: kind === "full" };
  const settled = () => {
    // Hand over synchronously, before any caller's continuation can admit a
    // cycle of its own alongside the follow-up.
    runningCycle = null;
    const next = followUp;
    followUp = null;
    next?.start();
  };
  promise.then(settled, settled);
  return promise;
}

/**
 * The background flush: send the outbox's events, nothing else. Quiet in the
 * status snapshot — the app is hidden, and the next full cycle reports. The
 * engine's push marks a refused batch failed; the next cycle retries it.
 */
async function runAcceptedPush(): Promise<SyncCycleOutcome> {
  const lease = connectionLease;
  let pushed: number;
  try {
    pushed = await (await resolveEngine(lease)).pushOnce();
  } catch (error) {
    throw lease.ended ? new SyncConnectionEndedError(error) : error;
  }
  return {
    pushed,
    pulled: 0,
    received: 0,
    blobs: 0,
    verified: 0,
    backfilled: 0,
    backfillRemaining: status.backfillRemaining,
    moreBlobs: false,
    blobsFailed: 0,
    bootstrapped: false,
  };
}

/**
 * Other devices' changes reached this device's projections: tell what shows
 * them. Merged events write projections straight through Rust, and nothing
 * else tells the mounted UI. Duplicate records another device imported are
 * collapsed first, so the reload paints the merged shelf, not a momentary
 * duplicate. Mounted conversations re-read too: their save path diffs the
 * in-memory transcript, and a stale one would keep hiding (though never
 * deleting — see ai_chat_commit) freshly merged peer messages. Roamed
 * preferences (theme, typography) are re-overlaid onto KV and announced.
 */
async function announceLanded(origin: DomainActor): Promise<void> {
  await reconcileDuplicateBooks();
  emitAppEvent("library-changed", {}, origin);
  emitAppEvent("conversations-changed", {}, origin);
  await refreshRoamingPreferences(origin);
}

async function runAcceptedCycle(origin: DomainActor): Promise<{ outcome: SyncCycleOutcome; next: RunStep }> {
  const work = narrate(origin);
  const { lease } = work;
  const run = syncRun;
  // Pages commit one by one: a cycle that fails after one landed (a later
  // page, the push it rethrows, the checkpoint) has still changed what the
  // views show, and the next cycle has nothing left to pull for it.
  let landed = false;
  landedSink = () => {
    landed = true;
  };
  try {
    // Denominators first: what the outbox holds now is what this cycle's push
    // and blob phases will work through. Best-effort — without them the ring
    // just stays indeterminate.
    let cycleTotals: SyncStatusSnapshot["cycleTotals"] = null;
    try {
      cycleTotals = await invoke<{ events: number; blobs: number }>("sync_outbox_counts");
    } catch {
      // Non-Tauri or transient failure: progress still renders, just unmeasured.
    }
    // Reading them took a moment, in which the reader may have signed out.
    if (lease.ended) throw new SyncConnectionEndedError();
    setStatus(
      {
        state: "syncing",
        progress: run.show({ ...freshProgress(), phase: "pull" }, cycleTotals?.blobs ?? null),
        waiting: null,
        retryAt: null,
        cycleTotals,
      },
      origin,
    );
    await flushRestoredCredentialPublications();
    let outcome: SyncCycleOutcome;
    try {
      outcome = await (await resolveEngine(lease)).syncOnce();
    } catch (error) {
      if (landed) {
        // The cycle's own failure is what its caller reports; this only
        // keeps what did land from staying invisible.
        await announceLanded(origin).catch((announceError: unknown) =>
          log.warn("could not show the changes a failed sync brought in", announceError),
        );
      }
      throw error;
    }
    const { pulled, bootstrapped } = outcome;
    if (landed || pulled > 0 || bootstrapped) await announceLanded(origin);
    // Its connection has ended: how it went says nothing about the one there is.
    if (lease.ended) return { outcome, next: "done" };
    const next = settleRound(run, outcome, origin);
    // Covers other devices extracted: fetch whatever the shelf still lacks.
    // Runs after EVERY cycle (not just pulls) because the peer's cover upload
    // produces no event to pull — only its bytes appearing on the relay.
    void hydrateMissingCovers(fetchRemoteBlob, { reset: pulled > 0 || bootstrapped, origin });
    // Imported fonts converge the same way: fetch missing bytes, release
    // bytes a pulled removal queued up.
    void hydrateMissingFonts(fetchRemoteBlob, { reset: pulled > 0 || bootstrapped, origin });
    return { outcome, next };
  } catch (error) {
    // The relay's cadence tries again on its own terms; a transport's run
    // decides in `syncNow` whether it waits.
    if (!lease.ended && status.backend !== "transport") syncRun = new SyncRun();
    throw lease.ended ? new SyncConnectionEndedError(error) : error;
  } finally {
    endNarration(work);
    landedSink = undefined;
  }
}

/**
 * What the status says after a round that ended, and what follows it. On a
 * transport the run itself goes on (`carryOnTransportRun`) and the status keeps
 * saying so; on the relay the cadence starts the next round, and between two of
 * them nothing runs.
 */
function settleRound(run: SyncRun, outcome: SyncCycleOutcome, origin: DomainActor): RunStep {
  const step = run.ended(outcome);
  const next = status.backend === "transport" ? step : "done";
  const refused = run.uploadErrorCode(outcome);
  const facts = {
    lastSyncAt: refused ? status.lastSyncAt : Date.now(),
    lastCycle: run.totals,
    backfillRemaining: outcome.backfillRemaining,
  };
  if (next === "again") settleStatus({ ...facts, state: "syncing", lastErrorCode: null }, origin);
  else if (next !== "done") settleWaiting(next.waitMs, null, facts, origin);
  else {
    // The relay's next round, if one is owed, belongs to the same queue.
    if (status.backend === "transport" || !owesMore(outcome)) syncRun = new SyncRun();
    settleStatus(
      { ...facts, state: refused ? "error" : "idle", lastErrorCode: refused, progress: null, cycleTotals: null },
      origin,
    );
  }
  return next;
}

/** The run waits for its server: still syncing, with nothing moving. */
function settleWaiting(
  waitMs: number,
  code: string | null,
  facts: Partial<SyncStatusSnapshot>,
  origin: DomainActor,
): void {
  settleStatus(
    {
      ...facts,
      state: "syncing",
      lastErrorCode: null,
      progress: null,
      cycleTotals: null,
      waiting: { until: Date.now() + waitMs, code },
    },
    origin,
  );
}

/**
 * Lazy blob download for read paths (library-db). The outcome names WHY the
 * bytes are or aren't available, because the reader's error surface owes the
 * user different words (and different actions) for "sync is off", "the relay
 * never got this file", and "the relay didn't answer":
 *
 * - `fetched`      — the bytes now sit in the local store; re-read them there.
 * - `unavailable`  — this device cannot ask at all (no sync / signed out).
 * - `missing`      — the relay answered: it has no such blob. The origin
 *                    device never (successfully) uploaded it.
 * - `failed`       — the ask itself failed: dead session, wrong server,
 *                    network, or ciphertext this passphrase cannot open.
 */
export type RemoteBlobFetch =
  | { outcome: "fetched" }
  | { outcome: "unavailable"; reason: "not-tauri" | "sync-off" | "not-connected" }
  | { outcome: "missing" }
  | {
      outcome: "failed";
      reason: "unauthenticated" | "misdirected" | "undecodable" | "unreachable";
      detail: string;
    };

export function fetchRemoteBlob(key: string, origin: DomainActor = "system"): Promise<RemoteBlobFetch> {
  origin = causalActor(origin);
  return syncWork.run(() => fetchAcceptedRemoteBlob(key, origin));
}

/** Read-only local admission used both by discovery and the accepted download.
 * Never resolves an engine, opens a transport, probes, or returns credentials. */
async function remoteBlobAdmission(): Promise<{
  reason?: "not-tauri" | "sync-off" | "not-connected";
  conditions: OperationCondition[];
}> {
  const blocked = (
    reason: "not-tauri" | "sync-off" | "not-connected",
    kind: OperationCondition["kind"],
    detail: string,
  ) => ({
    reason,
    conditions: [
      {
        kind,
        state: reason === "not-tauri" ? ("unavailable" as const) : ("unconfigured" as const),
        reason: detail,
        errorCode: "library/content-unavailable",
      },
    ],
  });
  if (!isTauri()) return blocked("not-tauri", "provider", "desktop-required");
  const profile = await getSyncProfile();
  if (!profile.syncEnabled) return blocked("sync-off", "provider", "source-sync-disabled");
  // A transport connection has no relay session — the master key plus the
  // profile binding are its whole credential set.
  const connection = parseTransportAccountId(profile.remoteAccountId);
  const credentials = await afterSecretWrites(
    () => !!getSecret("sync.master-key") && (!!connection || !!getSecret("sync.session")),
  );
  if (!credentials) return blocked("not-connected", "account", "source-sync-credentials-missing");
  if (connection && !findSyncTransport(connection.ref))
    return blocked("not-connected", "provider", "source-transport-unavailable");
  return {
    conditions: [
      { kind: "account", state: "satisfied", reason: "source-sync-credentials-present" },
      { kind: "provider", state: "unknown", reason: "source-download-not-checked" },
    ],
  };
}

export async function getRemoteBlobFetchConditions(signal?: AbortSignal): Promise<OperationCondition[]> {
  signal?.throwIfAborted();
  const result = await remoteBlobAdmission();
  signal?.throwIfAborted();
  return result.conditions;
}

async function fetchAcceptedRemoteBlob(
  key: string,
  origin: DomainActor = causalActor("system"),
): Promise<RemoteBlobFetch> {
  const admission = await remoteBlobAdmission();
  if (admission.reason) return { outcome: "unavailable", reason: admission.reason };
  // Surface the download like any sync activity: the indicator ring narrates
  // "syncing <book> n/m" while parts stream in, then yields to what else runs,
  // or to how sync stands.
  const work = narrate(origin);
  setStatus({ state: "syncing" }, origin);
  try {
    const result = await (await resolveEngine(work.lease)).fetchBlob(key);
    return result === "fetched" ? { outcome: "fetched" } : { outcome: "missing" };
  } catch (error) {
    log.warn(`remote blob fetch failed for "${key}"`, error);
    const detail = error instanceof Error ? error.message : String(error);
    if (isAuthRejection(error)) {
      return { outcome: "failed", reason: "unauthenticated", detail };
    }
    if (error instanceof RelayMisdirectedError) {
      return { outcome: "failed", reason: "misdirected", detail };
    }
    if (detail.startsWith("sync envelope:")) {
      return { outcome: "failed", reason: "undecodable", detail };
    }
    return { outcome: "failed", reason: "unreachable", detail };
  } finally {
    if (!endNarration(work)) setStatus({ state: settledState, progress: null }, origin);
  }
}

/**
 * Whether the sync backend holds each blob, asked without downloading. The
 * answer separates "can still be fetched" from "nothing left to fetch", which
 * a missing local file alone does not tell apart.
 *
 * - `held`        — per key, whether the backend has it.
 * - `unavailable` — this device cannot ask at all (no sync / signed out).
 * - `unknown`     — the ask could not be answered: dead session, wrong server,
 *                   network, or a backend that only answers by downloading.
 *
 * Not queued behind a running cycle: it reads the backend and writes nothing.
 */
export type RemoteBlobPresence =
  | { outcome: "held"; held: Record<string, boolean> }
  | { outcome: "unavailable"; reason: "not-tauri" | "sync-off" | "not-connected" }
  | { outcome: "unknown"; reason: "unauthenticated" | "misdirected" | "unreachable" | "unsupported" };

export async function probeRemoteBlobs(keys: readonly string[], signal?: AbortSignal): Promise<RemoteBlobPresence> {
  signal?.throwIfAborted();
  const admission = await remoteBlobAdmission();
  signal?.throwIfAborted();
  if (admission.reason) return { outcome: "unavailable", reason: admission.reason };
  try {
    const held = await (await resolveEngine()).hasBlobs(keys);
    signal?.throwIfAborted();
    return held === "unsupported" ? { outcome: "unknown", reason: "unsupported" } : { outcome: "held", held };
  } catch (error) {
    signal?.throwIfAborted();
    log.warn("remote blob presence check failed", error);
    if (isAuthRejection(error)) return { outcome: "unknown", reason: "unauthenticated" };
    if (error instanceof RelayMisdirectedError) return { outcome: "unknown", reason: "misdirected" };
    return { outcome: "unknown", reason: "unreachable" };
  }
}

/** Host-only backup admission. Acquire BEFORE plugin-data exclusion: an
 * accepted cycle may still need to finish its roaming preference overlay.
 * The supplied fetcher is valid only within this operation, allowing the v1
 * exporter to retrieve missing source bytes without waiting behind itself. */
export function withSyncBackup<T>(
  operation: (fetchBlob: typeof fetchRemoteBlob) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return syncWork.withPaused(async (runOwned) => {
    // Transport journals use the write-through KV queue; commit observers can
    // enqueue events after their native receipts. Preserve that causal tail.
    await flushLocalKV();
    // Cancelling backup must not release a cycle's still-dispatched event tail.
    await durableWrites.settle();
    signal?.throwIfAborted();
    return operation((key, origin) => runOwned(() => fetchAcceptedRemoteBlob(key, origin)));
  }, signal);
}

// ── Scheduler lifecycle ──────────────────────────────────────────────────────

/** Stop the cadence, and with it everything that runs on the connection. */
let disposeScheduler: (() => void) | null = null;
/** Stop the cadence alone: a change of connection has ended the rest. */
let stopCadence: (() => void) | null = null;
let connectionGeneration = 0;
/** When the relay cadence syncs next; null while it has nothing planned. */
let nextCycleAt: number | null = null;

/** A transport's run waiting for its server, to carry on when the wait is over. */
let transportWait: number | null = null;

function cancelTransportWait(): void {
  if (transportWait !== null) window.clearTimeout(transportWait);
  transportWait = null;
}

/**
 * A transport syncs only when asked, and nothing but this carries a run past
 * its first round: the next one at once while files are queued behind a full
 * batch, or after a wait when the server stopped answering partway. The status
 * stays "syncing" throughout, so one Sync now empties the outbox. A run that
 * outlives its connection ends with it.
 */
function carryOnTransportRun(step: RunStep, lease: ConnectionLease, origin: DomainActor): void {
  if (step === "done" || lease.ended) return;
  const nextRound = () => {
    if (lease.ended) return;
    void syncNow(origin).catch(() => {
      // syncNow logged the failure and published it in the status.
    });
  };
  if (step === "again") return nextRound();
  cancelTransportWait();
  transportWait = window.setTimeout(() => {
    transportWait = null;
    nextRound();
  }, step.waitMs);
}
export const getSyncConnectionGeneration = () => connectionGeneration;

/** Ends the running cadence's session; null while no relay connection runs. */
let rejectSession: ((origin: DomainActor) => void) | null = null;

/**
 * A relay request outside the cycles failed (the account read, the device
 * list). When the relay refused the session, the whole connection is signed
 * out, not just the page that asked: say so now rather than at the next cycle,
 * which can be minutes away. `generation` is the connection the request was
 * made on; what a former one hears says nothing about this one.
 */
export function noteRelayFailure(error: unknown, generation: number, origin: DomainActor = "system"): void {
  if (generation !== connectionGeneration || !isAuthRejection(error)) return;
  rejectSession?.(origin);
}

/**
 * Manual "sync now" (settings panel). Throws so the panel can toast failure.
 * On a transport this starts a run: the promise settles with its first round,
 * and the rest of the queue follows in the background. A run that is waiting
 * for its server goes on now instead of when the wait is over.
 */
export async function syncNow(origin: DomainActor = "user"): Promise<SyncCycleOutcome | null> {
  origin = causalActor(origin);
  cancelTransportWait();
  const lease = connectionLease;
  try {
    // HostSyncReceipt promises `already-running` (null) for a request made
    // while a round runs; it is not queued again.
    const run = await runCycle({ isCurrent: () => true, origin, kind: "full" }, "skip");
    if (run) carryOnTransportRun(run.next, lease, origin);
    return run?.outcome ?? null;
  } catch (error) {
    // The indicator belongs to the connection there is now.
    if (error instanceof SyncConnectionEndedError) throw error;
    const code = classifySyncError(error);
    if (status.backend === "transport") {
      const step = syncRun.failed(code);
      if (typeof step === "object") {
        log.info(`the sync server takes no more for now; going on in ${step.waitMs / 60_000} min`, error);
        settleWaiting(step.waitMs, code, { lastCycle: syncRun.totals }, origin);
        carryOnTransportRun(step, lease, origin);
        return null;
      }
    }
    const moved = syncRun.totals;
    syncRun = new SyncRun();
    log.error("manual sync failed", error);
    settleStatus(
      {
        ...(moved.pulled + moved.pushed + moved.blobs > 0 && { lastCycle: moved }),
        state: isAuthRejection(error) ? "unauthenticated" : "error",
        lastErrorCode: code,
        progress: null,
        cycleTotals: null,
        // The cadence's own next cycle stands, whatever this one met.
        retryAt: nextCycleAt,
      },
      origin,
    );
    throw error;
  }
}

/**
 * Start the cadence if (and only if) sync is enabled and the credentials are
 * present. Safe to call repeatedly — each call replaces the previous schedule.
 * Returns the disposer (also stored, for restartSyncScheduler).
 */
export function startSyncScheduler(origin: DomainActor = "system"): () => void {
  disposeScheduler?.();
  return beginScheduler(causalActor(origin));
}

/** Start the cadence on the connection there is, whose work may be running. */
function beginScheduler(origin: DomainActor): () => void {
  connectionGeneration++;
  cancelTransportWait();
  stopCadence?.();
  // Restarting is also the account-boundary transition. Clear the previous
  // account's live status synchronously while the persisted profile loads.
  settleStatus(
    {
      state: "disabled",
      accountConnected: false,
      backend: null,
      transportRef: null,
      lastSyncAt: null,
      lastErrorCode: null,
      progress: null,
      cycleTotals: null,
      lastCycle: null,
      backfillRemaining: 0,
    },
    origin,
  );
  if (!isTauri()) return () => {};

  let disposed = false;
  let timer: number | null = null;
  let pushDebounce: number | null = null;
  let failures = 0;
  let watchSocket: WebSocket | null = null;
  let watchConnecting = false;
  let watchRetries = 0;
  let watchReconnect: number | null = null;
  /** The relay has no live updates (an old or partial deployment). */
  let watchUnsupported = false;
  let doorbellDebounce: number | null = null;
  let sessionRejected = false;
  /** The app is in the background: local writes push without the debounce. */
  let backgrounded = typeof document !== "undefined" && document.visibilityState === "hidden";
  let stopWakeWatch: (() => void) | null = null;
  // Runs this scheduler already handles: a request that joins (or follows up
  // with) a run another request of ours started must not count its failure
  // twice or reschedule twice.
  const handledRuns = new WeakSet<Promise<CycleRun>>();
  // This device's label and the "library is on N devices" moment ride on
  // successful relay cycles (a transport has no device list).
  const devicePresence = createDevicePresence(syncRelayClient);
  let relayConnected = false;

  const schedule = (ms: number, origin?: DomainActor) => {
    if (disposed) return;
    if (timer !== null) window.clearTimeout(timer);
    nextCycleAt = Date.now() + ms;
    timer = window.setTimeout(() => {
      nextCycleAt = null;
      tick(origin);
    }, ms);
  };

  const dropWatchSocket = () => {
    const socket = watchSocket;
    watchSocket = null;
    if (!socket) return;
    // A socket we let go of reports nothing more: its close is ours.
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    socket.close();
  };

  // A dead session cannot heal on its own, so retrying (or keeping the
  // doorbell alive) would only hammer the relay with 401s. Go dormant; a
  // reconnect through the settings panel restarts the scheduler fresh.
  const onAuthRejected = (origin: DomainActor = "system") => {
    if (sessionRejected) return;
    sessionRejected = true;
    if (timer !== null) window.clearTimeout(timer);
    if (pushDebounce !== null) window.clearTimeout(pushDebounce);
    if (watchReconnect !== null) window.clearTimeout(watchReconnect);
    if (doorbellDebounce !== null) window.clearTimeout(doorbellDebounce);
    pushDebounce = watchReconnect = doorbellDebounce = nextCycleAt = null;
    dropWatchSocket();
    settleStatus(
      {
        state: "unauthenticated",
        lastErrorCode: null,
        progress: null,
        cycleTotals: null,
      },
      origin,
    );
  };

  const tick = (origin: DomainActor = causalActor("system"), kind: CycleKind = "full", whenBusy: WhenBusy = "join") => {
    if (disposed || sessionRejected) return;
    void runCycle({ isCurrent: () => !disposed && !sessionRejected, origin, kind }, whenBusy, (run) => {
      if (!handledRuns.has(run)) handleRun(run, origin);
    }).catch(() => {
      // Reported through handleRun: this is the same run's rejection.
    });
  };

  const handleRun = (run: Promise<CycleRun>, origin: DomainActor) => {
    handledRuns.add(run);
    void run
      .then((result) => {
        if (disposed) return;
        if (!result) {
          // A joined run that served nobody still current (it belonged to a
          // scheduler a reconnect replaced): keep the cadence alive.
          schedule(PULL_INTERVAL_MS);
          return;
        }
        failures = 0;
        // The relay answered: a doorbell waiting out its backoff can stop waiting.
        reconnectWatchNow();
        // A background push leaves the cadence alone; the full cycles own it.
        if (result.kind === "push") return;
        // Never rejects: upkeep failures are logged inside.
        if (relayConnected) void devicePresence.afterRelayCycle(origin);
        // Keep cycling briskly while a cycle left bounded work owed: a
        // bootstrapped device's pre-frontier log (each cycle backfills a
        // slice), or files queued behind a full upload pass — a new book's
        // events wait for its file, so twenty imports must not take four
        // polls to reach the other devices.
        const owed = owesMore(result.outcome);
        schedule(owed ? FOLLOW_UP_MS : PULL_INTERVAL_MS, owed ? origin : undefined);
      })
      .catch((error) => {
        if (disposed) return;
        // The change that ended it starts a cadence of its own.
        if (error instanceof SyncConnectionEndedError) return;
        if (isAuthRejection(error)) {
          onAuthRejected(origin);
          return;
        }
        failures += 1;
        log.error("sync cycle failed", error);
        // The pull half may well have landed before a later stage failed —
        // covers other devices extracted are still worth fetching. Not when
        // the relay itself is unreachable: that pass could only fail too.
        if (classifySyncError(error) !== ERR_SYNC_NETWORK) {
          void hydrateMissingCovers(fetchRemoteBlob, { origin });
          void hydrateMissingFonts(fetchRemoteBlob, { origin });
        }
        // A relay that said when to come back (its per-account request budget)
        // knows better than our backoff curve: resume right as the window
        // reopens, not ten minutes later.
        const retryAfter = error instanceof RelayError ? error.retryAfterMs : null;
        schedule(retryAfter ?? nextSyncDelayMs(failures, { baseMs: PULL_INTERVAL_MS }), origin);
        settleStatus(
          {
            state: "error",
            lastErrorCode: classifySyncError(error),
            progress: null,
            cycleTotals: null,
            retryAt: nextCycleAt,
          },
          origin,
        );
      });
  };

  // ── The doorbell: a WebSocket to the account mailbox ───────────────────────
  // The relay rings `{type:"changed",seq}` on every append; the handler just
  // runs the ordinary cycle, so notify-vs-poll never forks the sync logic.
  // The interval cadence stays as the safety net while the socket is down,
  // and a socket that is down always has its next attempt scheduled: a ticket
  // request that fails (no network yet after a wake), a socket the runtime
  // refuses and a socket that closes all retry on the same bounded backoff.
  const scheduleWatchRetry = (atLeastMs = 0) => {
    if (disposed || sessionRejected || watchUnsupported) return;
    if (watchReconnect !== null) window.clearTimeout(watchReconnect);
    const delay = Math.max(atLeastMs, Math.min(WATCH_RETRY_MAX_MS, WATCH_RETRY_BASE_MS * 2 ** watchRetries));
    watchRetries += 1;
    watchReconnect = window.setTimeout(() => {
      watchReconnect = null;
      void openWatch();
    }, delay);
  };

  /** Try now instead of at the backoff's next attempt (the device is back). */
  function reconnectWatchNow() {
    if (disposed || sessionRejected || watchUnsupported || watchSocket || watchConnecting) return;
    // Only a doorbell that is down and waiting reconnects: one that was never
    // started (transport mode, no session) has nothing to resume.
    if (watchReconnect === null) return;
    window.clearTimeout(watchReconnect);
    watchReconnect = null;
    void openWatch();
  }

  const openWatch = async () => {
    if (disposed || sessionRejected || watchUnsupported || watchSocket || watchConnecting) return;
    if (!getSecret("sync.session")) return;
    watchConnecting = true;
    // Trade the session for a one-shot short-TTL ticket over authenticated
    // HTTP: only the ticket rides in the socket URL, and it is consumed on
    // connect — an archived access log holds nothing reusable.
    let ticket: string;
    try {
      ticket = await syncRelayClient().watchTicket();
    } catch (error) {
      watchConnecting = false;
      if (isAuthRejection(error)) {
        onAuthRejected();
        return;
      }
      if (error instanceof RelayError && WATCH_UNSUPPORTED_STATUSES.has(error.status)) {
        watchUnsupported = true;
        log.warn("relay offers no live updates; polling only", error);
        return;
      }
      log.warn("watch ticket unavailable; polling until the doorbell reconnects", error);
      scheduleWatchRetry(error instanceof RelayError ? (error.retryAfterMs ?? 0) : 0);
      return;
    }
    watchConnecting = false;
    if (disposed || sessionRejected || watchSocket) return;
    const base = relayBaseUrl().replace(/^http/, "ws");
    let socket: WebSocket;
    try {
      socket = new WebSocket(`${base}/v1/events/watch?ticket=${encodeURIComponent(ticket)}`);
    } catch (error) {
      log.warn("watch socket rejected; polling until the doorbell reconnects", error);
      scheduleWatchRetry();
      return;
    }
    watchSocket = socket;
    socket.onopen = () => {
      watchRetries = 0;
      // Catch up on anything that rang while we were disconnected.
      tick();
    };
    socket.onmessage = () => {
      // Coalesce a burst of rings (a big push lands as many appends). A ring
      // is news: if a cycle is running, it may have pulled before this append.
      if (doorbellDebounce !== null) window.clearTimeout(doorbellDebounce);
      doorbellDebounce = window.setTimeout(() => {
        doorbellDebounce = null;
        tick(undefined, "full", "follow-up");
      }, 300);
    };
    socket.onclose = () => {
      if (watchSocket !== socket) return;
      watchSocket = null;
      scheduleWatchRetry();
    };
    socket.onerror = () => socket.close();
  };

  // Registered only once the connection is confirmed below: a local write on
  // a disconnected device (a preference at boot, anything after sign-out)
  // must not wake a cycle that can only fail with "no master key".
  const pushCauses = new ObservationCauses();
  let offBroadcast: (() => void) | null = null;
  let offExternal: (() => void) | null = null;
  let offTransportChanges: (() => void) | null = null;

  /** Push the outbox now, ahead of (and instead of) the debounce. */
  const pushNow = () => {
    if (pushDebounce !== null) window.clearTimeout(pushDebounce);
    pushDebounce = null;
    tick(actorFromEvent(pushCauses.take({})), "push", "follow-up");
  };

  const onLocalWrite = (event: object) => {
    if (disposed) return;
    pushCauses.add(event);
    if (backgrounded) {
      pushNow();
      return;
    }
    // In the foreground: push soon, but let a burst (import, batch edit) settle.
    if (pushDebounce !== null) window.clearTimeout(pushDebounce);
    pushDebounce = window.setTimeout(() => {
      pushDebounce = null;
      tick(actorFromEvent(pushCauses.take({})), "full", "follow-up");
    }, PUSH_DEBOUNCE_MS);
  };

  /**
   * The device is (probably) back: sync and reconnect the doorbell without
   * waiting out either backoff. Through a zero-delay timer so the signals
   * that arrive together (focus with visibility, wake with online) make one
   * round, not several.
   */
  const resume = () => {
    reconnectWatchNow();
    schedule(0);
  };
  const onFocus = () => resume();
  const onOnline = () => {
    // Connectivity changed: the doorbell's backoff was about the old network.
    watchRetries = 0;
    resume();
  };
  const onWake = (sleptMs: number) => {
    log.info(`device slept ~${Math.round(sleptMs / 1000)} s; resyncing`);
    // A socket that slept may be half-open: the relay dropped it, but no FIN
    // or RST ever reached this side, so it would sit "open" and silent.
    if (watchSocket) {
      dropWatchSocket();
      watchRetries = 0;
      scheduleWatchRetry();
    } else {
      watchRetries = 0;
    }
    resume();
  };
  /**
   * Becoming hidden: push the outbox at once, and keep pushing each local
   * write immediately while hidden — the reader closes its reading session on
   * this same hide (useReadingTimeTracker), and that event is committed a
   * moment later, so it rides the follow-up push. Best effort and bounded by
   * the relay client's deadlines: iOS suspends a backgrounded app within
   * seconds (Tauri requests no background task), Android freezes cached apps
   * shortly after, and neither may let a request finish. Whatever does not
   * leave stays in the outbox and goes with the cycle that runs when the app
   * is visible again. Becoming visible resumes the cadence: a backgrounded
   * webview pauses timers, so a scheduled retry may have slept indefinitely
   * (desktop windows fire plain `focus` instead).
   */
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      backgrounded = true;
      pushNow();
      return;
    }
    backgrounded = false;
    resume();
  };

  void (async () => {
    const profile = await getSyncProfile().catch((error: unknown) => {
      log.warn("Sync profile unreadable; scheduled sync stays off", error);
      return null;
    });
    if (disposed) return;
    const connection = parseTransportAccountId(profile?.remoteAccountId ?? null);
    // A transport connection has no relay session; the master key plus the
    // profile binding are its whole credential set.
    const credentialed = connection
      ? Boolean(getSecret("sync.master-key"))
      : Boolean(getSecret("sync.session") && getSecret("sync.master-key"));
    if (!profile?.syncEnabled || !profile.remoteAccountId || !credentialed) {
      return;
    }
    settleStatus(
      {
        state: "idle",
        accountConnected: true,
        backend: connection ? "transport" : "relay",
        transportRef: connection?.ref ?? null,
        lastSyncAt: lastSuccessfulSyncAt(profile),
      },
      origin,
    );
    // Duplicates that predate this build (or arrived while sync was off)
    // reconcile once at start; pull-time detection covers everything after.
    void syncWork.run(() => (disposed ? Promise.resolve(0) : reconcileDuplicateBooks()));
    if (connection) {
      // Manual cadence: the connection is bound and reported, nothing runs
      // until the user (or an Agent tool acting for them) asks. `syncNow`
      // resolves the transport from the registry per cycle, so a plugin that
      // is still activating simply fails that one explicit request with
      // "transport unavailable" instead of being polled for.
      //
      // A failure seen with the transport's previous configuration (its
      // server, folder or credentials, which the plugin's settings hold)
      // says nothing about the configuration it has now. When that changes,
      // the failure gives way, so the next Sync now is offered against what
      // the reader changed rather than withheld for what they fixed.
      let seen = findSyncTransport(connection.ref);
      let seenGeneration = seen?.generation ?? null;
      offTransportChanges = onSyncTransportsChanged((source) => {
        const entry = findSyncTransport(connection.ref);
        const generation = entry?.generation ?? null;
        if (entry === seen && generation === seenGeneration) return;
        seen = entry;
        seenGeneration = generation;
        if (!disposed && entry && settledState === "error")
          settleStatus({ state: "idle", lastErrorCode: null }, actorFromEvent(source));
      });
      return;
    }
    relayConnected = true;
    rejectSession = onAuthRejected;
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    stopWakeWatch = watchForWake(onWake);
    offBroadcast = onDomainEventBroadcast(onLocalWrite);
    // The `ra` CLI's writes land in the same outbox on this device; push them
    // on the same terms instead of waiting for the next periodic tick.
    const offCli = onAppEvent("store-changed-externally", onLocalWrite);
    const offStore = onAppEvent("store-events-committed", onLocalWrite);
    offExternal = () => {
      offCli();
      offStore();
    };
    // The doorbell socket is a relay feature.
    void openWatch();
    // A (re)connection is news: a cycle the previous connection left running
    // used its engine and its account, so this one waits for it, not shares it.
    tick(origin, "full", "follow-up");
  })();

  const stop = () => {
    if (disposed) return;
    disposed = true;
    nextCycleAt = null;
    if (relayConnected) rejectSession = null;
    if (timer !== null) window.clearTimeout(timer);
    if (pushDebounce !== null) window.clearTimeout(pushDebounce);
    if (watchReconnect !== null) window.clearTimeout(watchReconnect);
    if (doorbellDebounce !== null) window.clearTimeout(doorbellDebounce);
    dropWatchSocket();
    offBroadcast?.();
    offExternal?.();
    offTransportChanges?.();
    cancelTransportWait();
    stopWakeWatch?.();
    stopCoverHydration();
    stopFontHydration();
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("online", onOnline);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    stopCadence = null;
    disposeScheduler = null;
  };
  stopCadence = stop;
  disposeScheduler = () => {
    if (!disposed) void endConnection();
    stop();
  };
  return disposeScheduler;
}

/** Rebuild the engine from the persisted connection and rerun. */
export function restartSyncScheduler(origin: DomainActor = "system"): void {
  void endConnection();
  beginScheduler(causalActor(origin));
}

/**
 * Change the persisted connection while nothing runs on the old one, and start
 * the cadence on whatever is persisted after it, the change made or not.
 */
function changeConnection(change: () => Promise<void>, origin: DomainActor): Promise<void> {
  return syncWork.run(async () => {
    while (connectionChange) await connectionChange;
    const done = Promise.withResolvers<void>();
    connectionChange = done.promise;
    try {
      await endConnection();
      await change();
    } finally {
      connectionChange = null;
      done.resolve();
      beginScheduler(origin);
    }
  });
}

/**
 * Turn sync off in the profile before the first credential of another
 * connection is stored, and on again with the last write (`change` does that):
 * the app can quit between any two, and must not start next time with one
 * account's session and another's key.
 */
async function unbindProfile(): Promise<void> {
  const profile = await getSyncProfile();
  if (profile.syncEnabled) await setSyncProfile({ ...profile, syncEnabled: false });
}

// ── Connect / disconnect bookkeeping (called by the settings panel) ──────────

export async function persistConnection(
  options: {
    session: string;
    accountId: string;
    masterKeyBase64: string;
  },
  origin: DomainActor = "user",
): Promise<void> {
  origin = causalActor(origin);
  return changeConnection(async () => {
    await unbindProfile();
    await setSecretAsync("sync.session", options.session, "local", origin);
    await setSecretAsync("sync.master-key", options.masterKeyBase64, "local", origin);
    // Before the scheduler wakes up against this account: if the bookkeeping
    // belongs to a different one, it resets here — otherwise "already pushed"
    // marks earned against the OLD account's mailbox would silently withhold
    // the entire history from the new one.
    await adoptSyncAccount(options.accountId);
    const profile = await getSyncProfile();
    await setSyncProfile({
      ...profile,
      syncEnabled: true,
      remoteAccountId: options.accountId,
      encryptionKeyRef: "sync.master-key",
    });
    // The first cycle that succeeds on this connection says how many devices
    // the library is on now.
    await oweDevicesMoment(options.accountId);
    // Credentials that predate this connection (an API key entered while
    // offline) get sealed into the log now, so they roam without waiting for
    // their next edit.
    await republishRoamingSecrets();
  }, origin);
}

export async function disconnectSync(origin: DomainActor = "user"): Promise<void> {
  origin = causalActor(origin);
  return changeConnection(async () => {
    const profile = await getSyncProfile();
    // Only a relay connection has a server session to revoke; a transport
    // connection tears down locally (its remote is dumb storage).
    if (!parseTransportAccountId(profile.remoteAccountId)) {
      try {
        await syncRelayClient().logout();
      } catch {
        // Best effort — the local teardown must succeed regardless.
      }
    }
    await deleteSecretAsync("sync.session", "local", origin);
    await deleteSecretAsync("sync.master-key", "local", origin);
    await forgetDevicesMoment();
    await forgetKnownDevices();
    await setSyncProfile({
      ...profile,
      syncEnabled: false,
      remoteAccountId: null,
      encryptionKeyRef: null,
    });
  }, origin);
}

/**
 * Bind sync to a plugin transport's mailbox — the transport-mode counterpart
 * of `persistConnection`. The caller has already run the passphrase ritual
 * against the transport's key material (`establishEncryptionWithStore`);
 * this persists the outcome and hands the cadence over to the scheduler.
 * Mutual exclusion with the relay is structural: one profile row, one
 * master key, one outbox binding.
 */
export async function persistTransportConnection(
  options: {
    ref: string;
    endpointId: string;
    masterKeyBase64: string;
  },
  origin: DomainActor = "user",
): Promise<void> {
  origin = causalActor(origin);
  return changeConnection(async () => {
    await unbindProfile();
    await setSecretAsync("sync.master-key", options.masterKeyBase64, "local", origin);
    // No relay session in transport mode; a leftover one must not linger as a
    // phantom credential — nor a devices moment owed to it.
    await deleteSecretAsync("sync.session", "local", origin);
    await forgetDevicesMoment();
    await forgetKnownDevices();
    // Different mailbox ⇒ wholesale outbox/cursor reset, same as switching
    // relay accounts — "already pushed" was only ever true of the old remote.
    await adoptSyncAccount(transportAccountId(options.ref, options.endpointId));
    const profile = await getSyncProfile();
    await setSyncProfile({
      ...profile,
      syncEnabled: true,
      remoteAccountId: transportAccountId(options.ref, options.endpointId),
      encryptionKeyRef: "sync.master-key",
    });
    // Credentials that predate this connection (an API key entered while
    // offline) get sealed into the log now, so they roam without waiting for
    // their next edit.
    await republishRoamingSecrets();
  }, origin);
}
