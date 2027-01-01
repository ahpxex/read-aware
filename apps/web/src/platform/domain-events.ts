/**
 * The domain-event write seam (desktop).
 *
 * `domain_events` in SQLite is the append-only source of truth and the unit of
 * sync (CLAUDE.md > Memory and Context); the typed tables the app reads are
 * projections DERIVED from it. Persistence seams (library-db, annotation-db,
 * the reading-time tracker) state their intent as events and hand them to
 * `commitDomainEvents`; SQLite appends and applies them in one transaction.
 * Nothing in the app writes a projection row directly — the one exception is
 * book cover artwork, a local cache over object-storage content that is not a
 * domain fact and never enters the log.
 *
 * Envelope filling lives here: event id, HLC stamp, actor, aggregate routing.
 * The HLC is monotonic within a session and reseeds from the highest persisted
 * stamp at boot (`local_device_get`), so a wall clock stepping backwards across
 * restarts can never mint a duplicate stamp.
 *
 * Desktop-only: outside Tauri (vite dev / Storybook) every append is a no-op —
 * the browser shell has no event log, and its IndexedDB paths are dev scaffolding.
 */
import { invoke } from "./ipc";
import { rememberedRead } from "./remembered-read";
import {
  ERR_EVENT_HLC_CONFLICT,
  errorCode,
  type DomainEvent,
  type DomainEventEnvelope,
  type DomainEventType,
  type EventOrigin,
  type HlcStamp,
} from "@read-aware/core";
import { emitAppEvent } from "./app-events";
import { isTauri } from "./environment";
import { createHlcClock, plausibleWallTime } from "./hlc";
import { createLogger } from "./logger";
import { runDomainWrite } from "./domain-write-gate";
import { actorCause, actorOrigin, stampEventCause, type DomainActor } from "./domain-actor";

const log = createLogger("domain-events");

/**
 * What a call site provides: the typed event minus everything this module
 * fills in. `createdAt` is only passed by genesis backfill (historical rows).
 * `origin` defaults to `"user"`; seams reachable by the agent runtime or the
 * plugin data API thread the caller's origin through.
 */
export type DomainEventDraft = DomainEvent extends infer E
  ? E extends DomainEventEnvelope<infer T, infer P>
    ? { type: T; payload: P; createdAt?: string; origin?: DomainActor }
    : never
  : never;

/**
 * Aggregate routing: which projection object an event is "about", mirrored to
 * the `aggregate_type`/`aggregate_id` columns for per-object history queries.
 * Exhaustive over the event catalog — adding a variant without routing it is a
 * compile error. `null` = no single aggregate (e.g. profile).
 */
const AGGREGATE_ROUTES: Record<DomainEventType, { type: string; idKey: string } | null> = {
  "backup.restoreChunk": { type: "backup", idKey: "restoreId" },
  "backup.restored": { type: "backup", idKey: "restoreId" },
  "preference.changed": { type: "preference", idKey: "key" },
  "book.imported": { type: "book", idKey: "bookId" },
  "book.metadataEdited": { type: "book", idKey: "bookId" },
  "book.coverExtracted": { type: "book", idKey: "bookId" },
  "book.coverChosen": { type: "book", idKey: "bookId" },
  "book.coverProvided": { type: "book", idKey: "bookId" },
  "book.metadataSettled": { type: "book", idKey: "bookId" },
  "book.metadataExtracted": { type: "book", idKey: "bookId" },
  "book.metadataProvided": { type: "book", idKey: "bookId" },
  "book.tagsChanged": { type: "book", idKey: "bookId" },
  "book.rated": { type: "book", idKey: "bookId" },
  "tag.renamed": { type: "tag", idKey: "from" },
  "tag.removed": { type: "tag", idKey: "name" },
  "book.chapterDigested": { type: "book", idKey: "bookId" },
  "book.narrativityClassified": { type: "book", idKey: "bookId" },
  "book.spoilerProtectionSet": { type: "book", idKey: "bookId" },
  "book.merged": { type: "book", idKey: "keepId" },
  "book.opened": { type: "book", idKey: "bookId" },
  "book.starred": { type: "book", idKey: "bookId" },
  "book.finished": { type: "book", idKey: "bookId" },
  "book.removed": { type: "book", idKey: "bookId" },
  "book.restored": { type: "book", idKey: "bookId" },
  "collection.created": { type: "collection", idKey: "collectionId" },
  "collection.renamed": { type: "collection", idKey: "collectionId" },
  "collection.opened": { type: "collection", idKey: "collectionId" },
  "collection.removed": { type: "collection", idKey: "collectionId" },
  "book.addedToCollection": { type: "book", idKey: "bookId" },
  "book.removedFromCollection": { type: "book", idKey: "bookId" },
  "userFont.imported": { type: "userFont", idKey: "fontId" },
  "userFont.removed": { type: "userFont", idKey: "fontId" },
  "book.progressed": { type: "book", idKey: "bookId" },
  "book.timeRecorded": { type: "book", idKey: "bookId" },
  "book.sessionRecorded": { type: "book", idKey: "bookId" },
  "highlight.created": { type: "highlight", idKey: "highlightId" },
  "highlight.recolored": { type: "highlight", idKey: "highlightId" },
  "highlight.removed": { type: "highlight", idKey: "highlightId" },
  "note.created": { type: "note", idKey: "noteId" },
  "note.updated": { type: "note", idKey: "noteId" },
  "note.removed": { type: "note", idKey: "noteId" },
  "ask.recorded": { type: "ask", idKey: "askId" },
  "ask.removed": { type: "ask", idKey: "askId" },
  "bookmark.created": { type: "bookmark", idKey: "bookmarkId" },
  "bookmark.renamed": { type: "bookmark", idKey: "bookmarkId" },
  "bookmark.removed": { type: "bookmark", idKey: "bookmarkId" },
  // The store mints these with an aggregate of its own (plugin, collection, id).
  "pluginDocument.put": null,
  "pluginDocument.removed": null,
  "reminder.created": { type: "reminder", idKey: "reminderId" },
  "reminder.updated": { type: "reminder", idKey: "reminderId" },
  "reminder.enabledSet": { type: "reminder", idKey: "reminderId" },
  "reminder.removed": { type: "reminder", idKey: "reminderId" },
  "aiConversation.started": { type: "conversation", idKey: "conversationId" },
  "aiMessage.appended": { type: "conversation", idKey: "conversationId" },
  "aiMessage.removed": { type: "conversation", idKey: "conversationId" },
  "aiConversation.cleared": { type: "conversation", idKey: "conversationId" },
  "aiConversation.titled": { type: "conversation", idKey: "conversationId" },
  "aiMessage.marked": { type: "conversation", idKey: "conversationId" },
  "aiMessage.markChanged": { type: "conversation", idKey: "conversationId" },
  "aiMessage.unmarked": { type: "conversation", idKey: "conversationId" },
  "profile.updated": null,
  "profile.onboarded": null,
  // Retired: never written, only still present in older logs.
  "context.bundlePublished": null,
  "entity.resolved": { type: "entity", idKey: "entityId" },
  "entity.merged": { type: "entity", idKey: "keepId" },
  "memory.promoted": { type: "memory", idKey: "memoryId" },
  "memory.revised": { type: "memory", idKey: "memoryId" },
  "memory.superseded": { type: "memory", idKey: "memoryId" },
  "memory.feedback": { type: "memory", idKey: "memoryId" },
  "memory.forgotten": { type: "memory", idKey: "memoryId" },
};

/** Wire shape of the Rust `EventRow` (camelCase serde). */
export type EventRowWire = {
  id: string;
  type: string;
  hlc: HlcStamp;
  aggregateType?: string;
  aggregateId?: string;
  origin?: string;
  createdAt?: string;
  payload: unknown;
};

type LocalDeviceInfo = {
  deviceId: string;
  lastHlcWallMs: number | null;
  lastHlcCounter: number | null;
};

const clock = createHlcClock();
/** This install's device, read once (failures are asked again); the read
 *  reseeds the clock past every stamp the device already persisted. */
const getDeviceInfo = rememberedRead(() =>
  invoke<LocalDeviceInfo>("local_device_get").then((info) => {
    clock.seed(info.lastHlcWallMs, info.lastHlcCounter);
    return info;
  }),
);

/** This install's device id (also seeds the HLC clock on first ask) — the
 *  identity sync backends key per-device state on. */
export async function localDeviceId(): Promise<string> {
  return (await getDeviceInfo()).deviceId;
}

const nextHlc = (deviceId: string): HlcStamp => clock.next(deviceId);

/**
 * Mint log rows (id + HLC stamp) for drafts without committing them — for the
 * specialized transactional write paths: reading-time flush retires buckets
 * alongside its events; conditional annotations validate versions before
 * using the same event append/apply implementation in their transaction.
 */
export async function mintEventRows(drafts: DomainEventDraft[]): Promise<EventRowWire[]> {
  const { deviceId } = await getDeviceInfo();
  return drafts.map((draft) => toEventRow(draft, deviceId));
}

/** Specialized native decisions must follow the latest persisted frontier,
 * including restored checkpoints, while sharing the ordinary JS allocator. */
export async function mintEventRowsAfterCurrentFrontier(drafts: DomainEventDraft[]): Promise<EventRowWire[]> {
  const info = await invoke<LocalDeviceInfo>("local_device_get");
  clock.seed(info.lastHlcWallMs, info.lastHlcCounter);
  return drafts.map((draft) => toEventRow(draft, info.deviceId));
}

/** How many times a write runs when another process keeps taking its stamps. */
const STAMP_CONFLICT_ATTEMPTS = 3;

/**
 * Move the clock past every stamp the log holds now, whoever wrote it. The
 * app and the `ra` CLI share this device's id, so stamps the CLI committed are
 * invisible to the in-memory clock until this runs.
 */
export async function reseedClockFromFrontier(): Promise<void> {
  const info = await invoke<LocalDeviceInfo>("local_device_get");
  clock.seed(info.lastHlcWallMs, info.lastHlcCounter);
}

/**
 * Run a write that mints events (through `mintEventRows`) and commits them.
 * When another ReadAware process on this device already took one of its HLC
 * stamps, the store rejects the whole transaction with `event/hlc-conflict`
 * (nothing was written); the clock then moves past the log frontier and the
 * write runs again, minting fresh ids and stamps. `write` must therefore mint
 * inside itself and be safe to repeat.
 */
export async function retryStampConflicts<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write();
    } catch (error) {
      if (errorCode(error) !== ERR_EVENT_HLC_CONFLICT || attempt >= STAMP_CONFLICT_ATTEMPTS) throw error;
      log.warn("Event stamps taken by another ReadAware process; re-minting past the log frontier", {
        attempt,
      });
      await reseedClockFromFrontier();
    }
  }
}

/** Mint `drafts` and commit them through `send`, re-minting on a stamp conflict. */
export function dispatchMinted<T>(
  drafts: DomainEventDraft[],
  send: (events: EventRowWire[]) => Promise<T>,
): Promise<T> {
  return retryStampConflicts(async () => send(await mintEventRows(drafts)));
}

function toEventRow(draft: DomainEventDraft, deviceId: string): EventRowWire {
  actorCause(draft.origin);
  const route = AGGREGATE_ROUTES[draft.type];
  const aggregateId = route ? (draft.payload as Record<string, unknown>)[route.idKey] : undefined;
  return {
    id: crypto.randomUUID(),
    type: draft.type,
    hlc: nextHlc(deviceId),
    aggregateType: route?.type,
    aggregateId: typeof aggregateId === "string" ? aggregateId : undefined,
    origin: draft.origin === undefined ? undefined : actorOrigin(draft.origin),
    createdAt: draft.createdAt,
    payload: draft.payload,
  };
}

// --- In-app broadcast (the observation seam over the same vocabulary) --------

/**
 * A just-emitted domain event as in-app observers (the plugin runtime's domain
 * subscriptions) see it: the canonical type + payload with origin and display
 * time, minus persistence internals (HLC, ids). Broadcast happens on the UX
 * emit path only — genesis backfill replays history and must not fire live
 * observers.
 */
export type DomainEventBroadcast = {
  [K in DomainEventType]: {
    type: K;
    payload: Extract<DomainEvent, { type: K }>["payload"];
    createdAt: string;
    origin: EventOrigin;
  };
}[DomainEventType];

const domainListeners = new Set<(event: DomainEventBroadcast) => void>();

/** Observe every UX-emitted domain event; returns the unsubscribe. */
export function onDomainEventBroadcast(listener: (event: DomainEventBroadcast) => void): () => void {
  domainListeners.add(listener);
  return () => {
    domainListeners.delete(listener);
  };
}

/** Notify observers after a specialized transaction (reading-time flush or
 *  conditional annotation batch) has persisted its events. */
export function broadcastDomainEventDrafts(drafts: DomainEventDraft[]): void {
  broadcastDomainEvents(drafts);
}

export function broadcastDomainEvents(drafts: DomainEventDraft[]): void {
  for (const draft of drafts) actorCause(draft.origin);
  if (domainListeners.size === 0) return;
  const now = new Date().toISOString();
  for (const draft of drafts) {
    const event = stampEventCause(
      {
        type: draft.type,
        payload: draft.payload,
        createdAt: draft.createdAt ?? now,
        origin: draft.origin === undefined ? "user" : actorOrigin(draft.origin),
      } as DomainEventBroadcast,
      draft.origin,
    );
    for (const listener of [...domainListeners]) {
      try {
        listener(event);
      } catch (error) {
        log.error(`broadcast listener for "${draft.type}" failed`, error);
      }
    }
  }
}

/**
 * Append events WITHOUT applying them to the projections.
 *
 * The one caller is genesis backfill, which synthesizes creation events for
 * pre-event-era rows whose state the projection already holds. Everything that
 * CHANGES state uses `commitDomainEvents`.
 */
export async function appendDomainEvents(drafts: DomainEventDraft[]): Promise<void> {
  if (!isTauri() || drafts.length === 0) return;
  return runDomainWrite(async () => {
    const { deviceId } = await getDeviceInfo();
    const events = drafts.map((draft) => toEventRow(draft, deviceId));
    await invoke("append_events", { events });
  });
}

/** What the store did with a commit — see the Rust `CommitReport`. */
export type CommitReport = { appended: number; applied: number };

/**
 * THE write path: hand the events to SQLite, which appends them to the log and
 * applies them to the projections in ONE transaction.
 *
 * Callers no longer write projection rows themselves. That used to be a dual
 * write — event fire-and-forget on one side, `library_put_book` and friends on
 * the other — which could leave the log and the tables disagreeing with no way
 * to notice. Now the tables are DERIVED: whatever this commits is what the app
 * will read back, and `rebuild_projections` can reproduce it from the log alone.
 *
 * Throws if the store rejects the batch (nothing lands), so callers surface a
 * real failure instead of showing a change that was never persisted.
 */
export async function commitDomainEvents(...drafts: DomainEventDraft[]): Promise<CommitReport> {
  if (drafts.length === 0) return { appended: 0, applied: 0 };
  if (!isTauri()) {
    // Browser shell (vite dev / Storybook): no store at all. Observers still
    // fire so UI wiring can be exercised, but nothing is persisted.
    broadcastDomainEvents(drafts);
    return { appended: 0, applied: 0 };
  }
  return commitDomainEventBatch(drafts);
}

/** How `commitDomainEventBatch` prepares and dispatches one batch. */
export type DomainEventCommitOptions<R> = {
  /** Checked before envelope preparation and again right before dispatch.
   *  Once dispatched, cancellation cannot conceal a durable write: the batch
   *  still resolves and broadcasts. */
  signal?: AbortSignal;
  /** The caller's last check between envelope preparation and dispatch (e.g.
   *  re-validating a reader source); a throw aborts before anything is sent. */
  beforeDispatch?: () => Promise<void>;
  /** A specialized native committer that appends + applies `events` through
   *  `commit_events_in_transaction` in the SAME transaction as its own writes
   *  (e.g. `ai_chat_commit`). Defaults to plain `commit_events`. */
  dispatch?: (events: EventRowWire[]) => Promise<R>;
};

/**
 * The one mint → commit → broadcast sequence behind `commitDomainEvents`, for
 * callers that need cancellation, a pre-dispatch check, or a specialized
 * native committer. Desktop-only: callers handle the browser shell first.
 *
 * An empty batch is still dispatched: a specialized committer may carry writes
 * of its own (a presentation-only conversation save) that must pass through
 * the same write gate.
 */
export async function commitDomainEventBatch<R = CommitReport>(
  drafts: DomainEventDraft[],
  options: DomainEventCommitOptions<R> = {},
): Promise<R> {
  const { signal, beforeDispatch } = options;
  const dispatch =
    options.dispatch ?? ((events: EventRowWire[]) => invoke<CommitReport>("commit_events", { events }) as Promise<R>);
  return runDomainWrite(async () => {
    signal?.throwIfAborted();
    const result = await dispatchMinted(drafts, async (events) => {
      await beforeDispatch?.();
      signal?.throwIfAborted();
      return dispatch(events);
    });
    // Broadcast only after the write succeeded — in-app observers must never see
    // a change the store rejected.
    broadcastDomainEventDrafts(drafts);
    return result;
  });
}

/**
 * Merge remote HLC stamps into the local clock — the HLC "receive" rule,
 * called by the sync pull loop for every stamp BEFORE the events are applied.
 * Without it, a device whose wall clock lags a peer keeps minting stamps that
 * sort before events it has already merged, putting later local writes in the
 * causal past. (Across restarts the same guarantee comes from
 * `local_device_get` seeding from the whole log.)
 *
 * A stamp more than a day past every clock this device trusts is not adopted
 * (`MAX_CLOCK_DRIFT_MS` in ./hlc); the store holds its event back until its
 * time comes, and the clock follows the store's frontier after each apply.
 */
export function observeRemoteHlcStamps(stamps: HlcStamp[]): void {
  let ignored: HlcStamp | null = null;
  let ignoredCount = 0;
  for (const stamp of stamps) {
    if (clock.observe(stamp)) continue;
    ignoredCount += 1;
    if (!ignored || stamp.wallMs > ignored.wallMs) ignored = stamp;
  }
  if (ignored) {
    log.warn("Not following remote stamps far past this device's clock; their events wait for their time", {
      count: ignoredCount,
      wallMs: ignored.wallMs,
      deviceId: ignored.deviceId,
    });
  }
}

/**
 * The current time as reading statistics should file it: `Date.now()`, unless
 * this device's clock is far behind the time its log has already reached
 * (`plausibleWallTime`). Seeds the clock from the log first.
 */
export async function plausibleNow(reading: number = Date.now()): Promise<number> {
  try {
    await getDeviceInfo();
  } catch (error) {
    // Without the log's frontier the reading is the best estimate there is;
    // the write it times reports its own failure if the store is unreachable.
    log.warn("Could not read the log frontier to check the wall clock against", error);
  }
  return plausibleWallTime(reading, clock.logicalWall());
}

/**
 * Move the clock past stamps a native committer minted for this device (the
 * shared import pipeline mints inside its own write transaction), so the next
 * web-minted event sorts after them.
 */
export function observeCommittedStamps(stamps: HlcStamp[]): void {
  for (const stamp of stamps) clock.observe(stamp);
}

/**
 * Follow events the store minted inside a write that has no draft here (a
 * plugin's synced documents): move the clock past `stamp`, the newest of them,
 * and have sync send them. Without a stamp the write was no event.
 */
export function followStoreEvents(stamp: HlcStamp | null | undefined, actor?: DomainActor): void {
  if (!stamp) return;
  observeCommittedStamps([stamp]);
  emitAppEvent("store-events-committed", {}, actor);
}

/**
 * Aggregate ids already covered by any of the given event types. Backs genesis
 * reconciliation (which projection rows still need a creation event?).
 */
export async function listEventAggregateIds(types: DomainEventType[]): Promise<Set<string>> {
  if (!isTauri()) return new Set();
  const ids = await invoke<string[]>("list_event_aggregate_ids", { types });
  return new Set(ids);
}
