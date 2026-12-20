/**
 * Adapts a plugin sync transport (dumb remote storage of per-device event
 * batches — see `PluginSyncTransportSession` in @read-aware/plugin-types) to
 * the engine's `SyncRelayApi` (a single monotonically increasing pull
 * cursor).
 *
 * The relay assigns a server sequence on arrival; dumb storage cannot. The
 * bridge is a locally persisted, append-only JOURNAL of discovered batches:
 * the pull cursor is a position in that journal. The journal records
 * EXISTENCE (extended and durably saved before the page that depends on it is
 * returned), never consumption — consumption is the engine's cursor,
 * committed after apply. That split keeps every crash window safe:
 *
 *  - crash after journal save, before apply → same batches re-served, same
 *    positions (the journal is append-only, so positions never move);
 *  - journal lost entirely (KV wiped) → the cursor points past the rebuilt
 *    journal's end; the feed clamps to 0 and re-serves everything, and
 *    `apply_remote_events` drops the duplicates (INSERT OR IGNORE by event
 *    id). Losing bookkeeping costs a re-download, never data.
 *
 * A listed batch the transport cannot read yet (`getEventBatch` → null: the
 * upload has not finished, or the server's listing runs ahead of its reads)
 * is NOT consumed by moving past it. The journal remembers it as unread and
 * re-queues it — appends it again — at the next listing, so the cursor can
 * keep serving every other batch while that one is retried on each later
 * pull. Only once it has stayed unreadable for `UNREADABLE_GRACE_MS` across
 * `UNREADABLE_MIN_ATTEMPTS` reads is it given up as a torn write: the device
 * that wrote it never got its ack, so the same events re-enter that device's
 * next batch. The unread record is part of the journal and is saved before
 * the cursor can move past the batch it protects.
 *
 * Own-device batches are listed in the journal (positions must be identical
 * on every device-independent rebuild) but skipped when serving — their
 * events are already in the local log.
 */
import type { PluginSyncTransportSession, SealedEventWire } from "@read-aware/plugin-types";
import { createLogger } from "../logger";
import type { SyncRelayApi } from "./sync-engine";

const log = createLogger("transport-feed");

/** A listed batch that could not be read when it was served. */
export type TransportFeedUnread = {
  /** Interned device index (into `devices`). */
  device: number;
  batch: number;
  /** When it was first found unreadable (ms since epoch). */
  since: number;
  /** Failed reads so far. */
  attempts: number;
  /** Position of its re-queued copy in `order`; absent while it waits for
   *  the next listing to re-queue it. */
  at?: number;
  /** Unreadable past the grace period: served as empty from now on. Kept so
   *  a re-served position never starts the wait over. */
  givenUp?: true;
};

/** Persisted journal shape. `order` is append-only; `devices` interns ids. */
export type TransportFeedJournal = {
  endpointId: string;
  devices: string[];
  /** `[deviceIndex, batchIndex]` in discovery order. A batch that could not
   *  be read is appended again when it is re-queued, so a pair may repeat. */
  order: Array<[number, number]>;
  /** Batches that failed a read: owed a retry, or given up (absent in
   *  journals from older builds). */
  unread?: TransportFeedUnread[];
};

export type TransportFeedStore = {
  load(): TransportFeedJournal | null;
  /** Persist the journal. A returned promise must settle once the write is
   *  durable: the feed waits for it before handing out positions that rely on
   *  it, and a rejection fails the pull instead of serving. */
  save(journal: TransportFeedJournal): void | Promise<void>;
};

/** Synthetic per-event sequence recorded as push bookkeeping (`remote_id`).
 *  Diagnostic only — pull ordering comes from the journal, never from this. */
const BATCH_SEQ_STRIDE = 1_000_000;

/** How long a listed batch may stay unreadable before it is given up as a
 *  torn write. Uploads in flight (the WebDAV data timeout is five minutes) and
 *  servers whose listings run ahead of their reads settle within minutes; a
 *  day leaves a wide margin, and a re-queued batch holds nothing else back. */
export const UNREADABLE_GRACE_MS = 24 * 60 * 60 * 1000;
/** …and across at least this many failed reads, so a device that syncs
 *  rarely still retries a few times before giving a batch up. */
export const UNREADABLE_MIN_ATTEMPTS = 3;

export type TransportFeedOptions = {
  /** Resolve the live session (re-resolved per operation so a restarted
   *  plugin worker heals without rebuilding the engine). */
  session: () => Promise<PluginSyncTransportSession>;
  /** This device's id — names the batch directory pushes land in. */
  deviceId: string;
  /** The endpoint the connection ritual bound; journals from any other
   *  endpoint are stale bookkeeping and reset. */
  endpointId: string;
  store: TransportFeedStore;
  /** Clock for the unreadable-batch grace period (tests inject one). */
  now?: () => number;
};

const isIndex = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** The stored journal when it is well formed and bound to this endpoint. */
function usableJournal(stored: TransportFeedJournal | null, endpointId: string): TransportFeedJournal | null {
  if (!stored || stored.endpointId !== endpointId) return null;
  const { devices, order } = stored;
  if (!Array.isArray(devices) || !devices.every((id) => typeof id === "string")) return null;
  if (
    !Array.isArray(order) ||
    !order.every((entry) => Array.isArray(entry) && isIndex(entry[0]) && entry[0] < devices.length && isIndex(entry[1]))
  ) {
    return null;
  }
  const unread = Array.isArray(stored.unread)
    ? stored.unread.filter(
        (record) =>
          record !== null &&
          typeof record === "object" &&
          isIndex(record.device) &&
          record.device < devices.length &&
          isIndex(record.batch) &&
          typeof record.since === "number" &&
          isIndex(record.attempts) &&
          (record.at === undefined || (isIndex(record.at) && record.at < order.length)) &&
          (record.givenUp === undefined || record.givenUp === true),
      )
    : [];
  return { endpointId, devices, order, unread };
}

const pairKey = (device: number, batch: number) => `${device}:${batch}`;

export function createTransportFeedRelay(options: TransportFeedOptions): SyncRelayApi {
  const { deviceId, endpointId, store } = options;
  const now = options.now ?? Date.now;

  /** Next batch index for our own pushes; null = derive from a fresh remote
   *  listing. Reset on any push failure so a collision or lost ack re-syncs
   *  with what the remote actually holds. */
  let ownNext: number | null = null;

  function loadJournal(): TransportFeedJournal & { unread: TransportFeedUnread[] } {
    const journal = usableJournal(store.load(), endpointId);
    if (journal) return journal as TransportFeedJournal & { unread: TransportFeedUnread[] };
    return { endpointId, devices: [], order: [], unread: [] };
  }

  /** Per-device batch counts as the journal currently knows them. Re-queued
   *  copies repeat a pair, so the count is the highest index + 1. */
  function knownCounts(journal: TransportFeedJournal): Map<number, number> {
    const counts = new Map<number, number>();
    for (const [device, batch] of journal.order) {
      if (batch + 1 > (counts.get(device) ?? 0)) counts.set(device, batch + 1);
    }
    return counts;
  }

  /**
   * Bring the journal up to date with the remote listing. New batches append
   * in deterministic order (device id ascending, batch index ascending), so
   * two extensions from the same remote state produce the same journal. Then
   * every unread batch waiting for a retry is re-queued behind them — the
   * ones that already failed during this pull (`failedNow`) last, and the
   * returned `servable` ends before them: read again at once they would only
   * fail again.
   */
  async function extendJournal(
    session: PluginSyncTransportSession,
    journal: TransportFeedJournal & { unread: TransportFeedUnread[] },
    failedNow: ReadonlySet<string>,
  ): Promise<{ grew: boolean; servable: number }> {
    const listing = await session.listEventBatches();
    const counts = knownCounts(journal);
    const deviceIndex = new Map(journal.devices.map((id, index) => [id, index]));
    let grew = false;
    for (const remote of [...listing].sort((a, b) =>
      a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0,
    )) {
      let index = deviceIndex.get(remote.deviceId);
      if (index === undefined) {
        index = journal.devices.length;
        journal.devices.push(remote.deviceId);
        deviceIndex.set(remote.deviceId, index);
      }
      const known = counts.get(index) ?? 0;
      for (let batch = known; batch < remote.count; batch += 1) {
        journal.order.push([index, batch]);
        grew = true;
      }
    }
    const parked = journal.unread.filter((record) => record.at === undefined && !record.givenUp);
    const now = (record: TransportFeedUnread) => failedNow.has(pairKey(record.device, record.batch));
    let servable = journal.order.length;
    for (const record of [...parked.filter((record) => !now(record)), ...parked.filter(now)]) {
      if (!now(record)) servable += 1;
      record.at = journal.order.length;
      journal.order.push([record.device, record.batch]);
      grew = true;
    }
    return { grew, servable };
  }

  /**
   * Record a failed read of a batch: start its unread record, or count the
   * attempt and park it for the next listing to re-queue — or, once the grace
   * period is spent, give it up for good.
   */
  function noteUnreadable(
    journal: { devices: string[]; unread: TransportFeedUnread[] },
    record: TransportFeedUnread | undefined,
    device: number,
    batch: number,
  ): void {
    const time = now();
    if (!record) {
      journal.unread.push({ device, batch, since: time, attempts: 1 });
      return;
    }
    record.attempts += 1;
    delete record.at;
    if (record.attempts >= UNREADABLE_MIN_ATTEMPTS && time - record.since >= UNREADABLE_GRACE_MS) {
      record.givenUp = true;
      log.warn(
        `giving up batch ${batch} of device ${journal.devices[device]}: listed but unreadable since ` +
          `${new Date(record.since).toISOString()} after ${record.attempts} reads; treating it as a torn write`,
      );
    }
  }

  return {
    async pushEvents(events: SealedEventWire[]): Promise<Record<string, number>> {
      const session = await options.session();
      if (ownNext === null) {
        const listing = await session.listEventBatches();
        ownNext = listing.find((entry) => entry.deviceId === deviceId)?.count ?? 0;
      }
      const index = ownNext;
      try {
        await session.putEventBatch(deviceId, index, events);
      } catch (error) {
        // Whatever went wrong (collision, network, lost ack), the remote's
        // truth is the listing — re-derive before the retry.
        ownNext = null;
        throw error;
      }
      ownNext = index + 1;
      return Object.fromEntries(events.map((event, position) => [event.id, index * BATCH_SEQ_STRIDE + position]));
    },

    async pullEvents(after: number, limit: number): Promise<{ events: SealedEventWire[]; next: number }> {
      const session = await options.session();
      const journal = loadJournal();
      let position = after < 0 ? 0 : after;
      const events: SealedEventWire[] = [];
      let changed = false;
      // First occurrence of every pair. A later occurrence is a re-queued
      // copy; while a batch is owed, only its current copy (`at`) is read.
      const first = new Map<string, number>();
      const noteFirst = (from: number) => {
        for (let index = from; index < journal.order.length; index += 1) {
          const [device, batch] = journal.order[index];
          const key = pairKey(device, batch);
          if (!first.has(key)) first.set(key, index);
        }
      };
      noteFirst(0);
      // A queued copy behind the resume point would never be read: park it
      // so the next listing re-queues it.
      for (const record of journal.unread) {
        if (record.at !== undefined && record.at < position) {
          delete record.at;
          changed = true;
        }
      }
      // Whole batches only — the cursor is batch-granular. A page must reach
      // `limit` whenever more data exists: the engine reads a short page as
      // the end of the feed. So serve from the journal first, and before ever
      // returning a short page, refresh the journal from the remote listing
      // once — the genuinely-final page is the one that stays short even
      // against a fresh listing. Copies of batches that already failed during
      // this pull wait for the next one: read again at once they would only
      // fail again.
      let end = journal.order.length;
      let listed = false;
      const failedNow = new Set<string>();
      for (;;) {
        while (position < end && events.length < limit) {
          const [device, batch] = journal.order[position];
          const owner = journal.devices[device];
          const key = pairKey(device, batch);
          const record = journal.unread.find((entry) => entry.device === device && entry.batch === batch);
          const read =
            owner !== deviceId && (record ? !record.givenUp && record.at === position : first.get(key) === position);
          if (read) {
            const batchEvents = await session.getEventBatch(owner, batch);
            if (batchEvents === null) {
              noteUnreadable(journal, record, device, batch);
              failedNow.add(key);
            } else {
              events.push(...batchEvents);
              if (record) journal.unread = journal.unread.filter((entry) => entry !== record);
            }
            changed ||= batchEvents === null || record !== undefined;
          }
          position += 1;
        }
        if (events.length >= limit || listed) break;
        const before = journal.order.length;
        const extension = await extendJournal(session, journal, failedNow);
        noteFirst(before);
        changed ||= extension.grew;
        end = extension.servable;
        listed = true;
        // Past the end even after a fresh listing: the journal was lost and
        // rebuilt shorter. Re-serve from the start; apply is idempotent.
        if (position > journal.order.length) position = 0;
      }
      // The positions handed out below rely on this journal — including the
      // unread records that keep a skipped batch owed. Durable first.
      if (changed) await store.save(journal);
      return { events, next: position };
    },

    async putBlob(key, bytes) {
      await (await options.session()).putBlob(key, bytes);
    },
    async getBlob(key) {
      return (await options.session()).getBlob(key);
    },
    async putBlobPart(key, index, parts, bytes) {
      await (await options.session()).putBlobPart(key, index, parts, bytes);
    },
    async commitBlob(key, parts) {
      await (await options.session()).commitBlob(key, parts);
    },
    async getBlobPart(key, index) {
      return (await options.session()).getBlobPart(key, index);
    },
  };
}
