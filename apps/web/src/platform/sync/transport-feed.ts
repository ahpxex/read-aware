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
 *  - journal lost, reset or rolled back (it lives in KV, the cursor in the
 *    engine's sync tables) → a position means nothing in another journal: a
 *    journal rebuilt from a remote that has grown since lists the batches in
 *    a different order, and a position from the old order would skip some.
 *    So the cursor carries, next to the position, a digest of the journal
 *    prefix it covers (by device id and batch index) and of the unread
 *    batches in that prefix the journal still owes. When the journal at hand
 *    does not reproduce both, the feed re-serves from the start
 *    and `apply_remote_events` drops the duplicates (INSERT OR IGNORE by
 *    event id). Losing bookkeeping costs a re-download, never data.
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
 * the cursor can move past the batch it protects. A record outlives the debt:
 * once its copy is read it stays, marked read and pinned to the position that
 * read it, so a cursor handed out while the batch was owed still matches the
 * journal, and re-serving that position after a crash reads the batch again
 * (the same batches at the same positions) instead of the whole mailbox.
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
  /** Read since, at position `at`: nothing is owed. Kept so the cursors that
   *  relied on the debt keep matching, and so re-serving `at` reads it again. */
  read?: true;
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

/**
 * Batch reads one page makes at most. Every read is a request to the
 * plugin's server, and the host allows a plugin a limited number a minute
 * (`services/network-transfer-budget`): a page of small batches that needed
 * more could never be served, and a pull refused halfway kept nothing, so it
 * failed again from the same place on every later sync. A page this size
 * stays well inside a minute's requests, and the engine keeps each one.
 */
export const MAX_BATCH_READS_PER_PAGE = 32;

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
  // An unread record is a debt: one that cannot be trusted discards the whole
  // journal (and with it the cursor's match), never just the record.
  const unread = stored.unread ?? [];
  if (
    !Array.isArray(unread) ||
    !unread.every(
      (record) =>
        record !== null &&
        typeof record === "object" &&
        isIndex(record.device) &&
        record.device < devices.length &&
        isIndex(record.batch) &&
        typeof record.since === "number" &&
        isIndex(record.attempts) &&
        (record.at === undefined || (isIndex(record.at) && record.at < order.length)) &&
        (record.givenUp === undefined || record.givenUp === true) &&
        (record.read === undefined || (record.read === true && record.at !== undefined)),
    )
  ) {
    return null;
  }
  return { endpointId, devices, order, unread };
}

const pairKey = (device: number, batch: number) => `${device}:${batch}`;

/**
 * Cursor layout: the journal position in the low 28 bits, and above it a
 * 25-bit digest (never 0) of the journal state the position relies on (see
 * `journalTag`) — 53
 * bits, exactly a safe integer, opaque to the engine (a transport feed has no
 * mailbox seqs, so nothing reads the cursor as one). Position 0 covers
 * nothing and is plain 0; a positive cursor below 2^28 comes from a build
 * that did not tag cursors and is not trusted.
 */
const POSITION_SPAN = 2 ** 28;
const TAG_SPAN = 2 ** 25 - 1;

const rotl = (value: number, by: number) => (value << by) | (value >>> (32 - by));

/** One 32-bit word into a murmur3-style running hash. */
function mixWord(hash: number, word: number): number {
  let k = Math.imul(word, 0xcc9e2d51);
  k = Math.imul(rotl(k, 15), 0x1b873593);
  return (Math.imul(rotl(hash ^ k, 13), 5) + 0xe6546b64) | 0;
}

function hashText(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return hash;
}

const DIGEST_SEED = 0x5241_4a46;

/** murmur3's fmix32 avalanche. */
function finalize(hash: number): number {
  let value = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35);
  return (value ^ (value >>> 16)) >>> 0;
}

/**
 * The tag a cursor at `length` carries, computed over the journal at hand.
 * It covers what the position relies on:
 *
 *  - the prefix `order[0..length)`, hashed by device ID (not the interned
 *    index, so a rebuild that interns devices in another order but lists the
 *    same batches matches) and extended incrementally — the journal is
 *    append-only;
 *  - the unread records of batches that first appear inside that prefix: the
 *    position moved past them only because the journal still owes them. A
 *    rebuild can reproduce the prefix but not those debts, so it must not
 *    match. Whether a record is still owed or since given up does not
 *    matter — the journal knows it either way.
 *
 * `firstSeen` maps a pair key to its first position in `order`.
 */
function journalTag(
  journal: TransportFeedJournal & { unread: TransportFeedUnread[] },
  firstSeen: ReadonlyMap<string, number>,
): (length: number) => number {
  const deviceHashes = new Map<string, number>();
  const idHash = (id: string) => {
    let hash = deviceHashes.get(id);
    if (hash === undefined) {
      hash = hashText(id);
      deviceHashes.set(id, hash);
    }
    return hash;
  };
  const pairHash = (hash: number, device: number, batch: number) =>
    mixWord(mixWord(mixWord(hash, idHash(journal.devices[device])), batch >>> 0), Math.floor(batch / 2 ** 32));
  let prefix = DIGEST_SEED;
  let covered = 0;
  return (length) => {
    if (length < covered) {
      prefix = DIGEST_SEED;
      covered = 0;
    }
    for (; covered < length; covered += 1) {
      const [device, batch] = journal.order[covered];
      prefix = pairHash(prefix, device, batch);
    }
    // Debts hash order-independently: each one alone, summed.
    let debts = 0;
    for (const record of journal.unread) {
      const first = firstSeen.get(pairKey(record.device, record.batch));
      if (first === undefined || first >= length) continue;
      debts = (debts + finalize(pairHash(DIGEST_SEED, record.device, record.batch))) >>> 0;
    }
    const tag = finalize(mixWord(mixWord(prefix, debts), length));
    return (tag % TAG_SPAN) + 1;
  };
}

/** The journal position a cursor names, before it is checked. */
const cursorPosition = (cursor: number): number =>
  Number.isSafeInteger(cursor) && cursor > 0 ? cursor % POSITION_SPAN : 0;

/**
 * The journal position a cursor resumes from: its own, when the journal at
 * hand reproduces the prefix the cursor covers; otherwise 0 — re-serving
 * everything is idempotent, while resuming in a journal the cursor was not
 * computed against could skip batches for good.
 */
function resumePosition(after: number, journal: TransportFeedJournal, tagAt: (length: number) => number): number {
  if (!Number.isSafeInteger(after) || after <= 0) return 0;
  const position = cursorPosition(after);
  const tag = Math.floor(after / POSITION_SPAN);
  if (tag === 0) {
    log.info("pull cursor predates journal digests; reading the mailbox again from the start");
    return 0;
  }
  if (position === 0 || position > journal.order.length || tagAt(position) !== tag) {
    log.warn("transport journal does not match the pull cursor (lost or rolled back); reading the mailbox again");
    return 0;
  }
  return position;
}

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
    const parked = journal.unread.filter((record) => record.at === undefined && !record.givenUp && !record.read);
    const failedThisPull = (record: TransportFeedUnread) => failedNow.has(pairKey(record.device, record.batch));
    let servable = journal.order.length;
    for (const record of [...parked.filter((record) => !failedThisPull(record)), ...parked.filter(failedThisPull)]) {
      if (!failedThisPull(record)) servable += 1;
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
    delete record.at;
    if (record.read) {
      // A read batch served again (a crash replay) that now fails is owed
      // again — whether its events were applied before the crash is not known
      // here — as a fresh debt with a grace period of its own: it was whole
      // once, so its writer holds no unacknowledged copy to send again.
      delete record.read;
      record.since = time;
      record.attempts = 1;
      return;
    }
    record.attempts += 1;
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

    async pullEvents(
      after: number,
      limit: number,
    ): Promise<{ events: SealedEventWire[]; next: number; more?: boolean }> {
      const session = await options.session();
      const journal = loadJournal();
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
      const tagAt = journalTag(journal, first);
      // Whole batches only — the cursor is batch-granular. A page must reach
      // `limit` whenever more data exists, or say `more`: the engine reads a
      // plain short page as the end of the feed. So serve from the journal
      // first, and before ever returning a short page, refresh the journal
      // from the remote listing once — the genuinely-final page is the one
      // that stays short even against a fresh listing. A page that has made
      // `MAX_BATCH_READS_PER_PAGE` reads ends there, short and with `more`.
      // Copies of batches that already failed during this pull wait for the
      // next one: read again at once they would only fail again.
      let end = journal.order.length;
      let listed = false;
      const failedNow = new Set<string>();
      const extend = async () => {
        const before = journal.order.length;
        const extension = await extendJournal(session, journal, failedNow);
        noteFirst(before);
        changed ||= extension.grew;
        end = extension.servable;
        listed = true;
      };
      // A cursor past the journal's end: the journal was lost or rolled back.
      // List first — rebuilt from a remote that has not changed since, the
      // journal reproduces the prefix and the cursor still holds.
      if (cursorPosition(after) > journal.order.length) await extend();
      let position = resumePosition(after, journal, tagAt);
      // A queued copy behind the resume point would never be read: park it
      // so the next listing re-queues it. (A read one is not owed.)
      for (const record of journal.unread) {
        if (!record.read && record.at !== undefined && record.at < position) {
          delete record.at;
          changed = true;
        }
      }
      let reads = 0;
      for (;;) {
        while (position < end && events.length < limit && reads < MAX_BATCH_READS_PER_PAGE) {
          const [device, batch] = journal.order[position];
          const owner = journal.devices[device];
          const key = pairKey(device, batch);
          const record = journal.unread.find((entry) => entry.device === device && entry.batch === batch);
          const read =
            owner !== deviceId && (record ? !record.givenUp && record.at === position : first.get(key) === position);
          if (read) {
            reads += 1;
            const batchEvents = await session.getEventBatch(owner, batch);
            if (batchEvents === null) {
              noteUnreadable(journal, record, device, batch);
              failedNow.add(key);
            } else {
              events.push(...batchEvents);
              if (record && !record.read) {
                record.read = true;
                changed = true;
              }
            }
            changed ||= batchEvents === null;
          }
          position += 1;
        }
        if (events.length >= limit || listed || reads >= MAX_BATCH_READS_PER_PAGE) break;
        await extend();
      }
      // The positions handed out below rely on this journal — including the
      // unread records that keep a skipped batch owed. Durable first.
      if (changed) await store.save(journal);
      if (position >= POSITION_SPAN) {
        // 2^28 journal entries: far beyond any real mailbox, but never wrap.
        throw new Error("transport feed: the journal outgrew the pull cursor");
      }
      const next = position === 0 ? 0 : tagAt(position) * POSITION_SPAN + position;
      // Ended by its reads, not by the feed: the next page goes on from here.
      return events.length < limit && reads >= MAX_BATCH_READS_PER_PAGE
        ? { events, next, more: true }
        : { events, next };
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
