/**
 * The mailbox's SQL, shared verbatim between the Durable Object (SQLite
 * storage API) and the bun:sqlite-backed tests. `server_seq` comes from
 * AUTOINCREMENT: monotonic, never reused, and the DO's single-threaded
 * execution makes assignment race-free without any locking of our own.
 *
 * Billing shape: Durable Object SQLite bills every row a statement READS, so
 * no hot path may scan the events table. The stored-event total lives in a
 * one-row `mailbox_meta` counter maintained in the same transaction as the
 * rows it counts; quota checks and `/v1/account` read one row, not N.
 */
import type { SealedEventWire } from "@read-aware/core";

/** The one sql-execution shape both `ctx.storage.sql` and the tests provide. */
export type SqlExec = {
  exec(
    query: string,
    ...bindings: (string | number | null)[]
  ): {
    toArray(): Record<string, unknown>[];
  };
};

/**
 * Run `fn` as one atomic SQLite transaction: `ctx.storage.transactionSync`
 * in the DO, `db.transaction` under bun:sqlite. Every write that touches
 * both `events` and the counter goes through it — a throw halfway rolls
 * both back, so the counter can never drift from the table.
 */
export type SqlTransact = <T>(fn: () => T) => T;

export type AppendOutcome =
  | {
      /** Event id → server_seq, for every id in the batch (new or known). */
      seqs: Record<string, number>;
      /** How many of the batch's events were NEW rows. */
      appended: number;
    }
  | "full"
  /** The account was deleted: the mailbox takes nothing more. */
  | "closed";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS events (
     seq          INTEGER PRIMARY KEY AUTOINCREMENT,
     event_id     TEXT NOT NULL UNIQUE,
     hlc_wall_ms  INTEGER NOT NULL,
     hlc_counter  INTEGER NOT NULL,
     hlc_device   TEXT NOT NULL,
     envelope_json TEXT NOT NULL,
     received_at  TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS mailbox_meta (
     id           INTEGER PRIMARY KEY CHECK (id = 1),
     event_count  INTEGER NOT NULL
   )`,
  // The deletion feed (DELETE /v1/blobs): one row per key deleted, written
  // once its bytes are gone. A key deleted again is renumbered, so a reader
  // past its old row still sees the new one. (`announced` is 1 on every row;
  // earlier builds kept deletions under way here as 0, see `ensureSchema`.)
  `CREATE TABLE IF NOT EXISTS blob_deletions (
     seq          INTEGER PRIMARY KEY AUTOINCREMENT,
     blob_key     TEXT NOT NULL UNIQUE,
     announced    INTEGER NOT NULL,
     deleted_at   TEXT NOT NULL
   )`,
  // The cap prunes the oldest row and readers page by seq: seeks on this index.
  `CREATE INDEX IF NOT EXISTS blob_deletions_announced_seq ON blob_deletions (announced, seq)`,
  // Its row count (the cap is checked without a scan) and the highest seq
  // pruned to honour the cap: a reader whose cursor is below it missed
  // deletions and must re-verify what it believes the relay holds.
  `CREATE TABLE IF NOT EXISTS blob_deletions_meta (
     id             INTEGER PRIMARY KEY CHECK (id = 1),
     row_count      INTEGER NOT NULL,
     pruned_through INTEGER NOT NULL
   )`,
  // Deletions under way, one row each: noted before the request touches the
  // shelf, settled after. A row left by a request that died is announced by
  // the feed itself (BLOB_DELETION_GRACE_MS). Each deletion has a note of its
  // own: two of one key overlap, and one finishing must not settle the other
  // (specs/sync/relay-blobs.qnt).
  `CREATE TABLE IF NOT EXISTS blob_deletion_notes (
     id           INTEGER PRIMARY KEY AUTOINCREMENT,
     blob_key     TEXT NOT NULL,
     noted_at_ms  INTEGER NOT NULL
   )`,
  // Who may commit a version of a key and sweep the others right now.
  `CREATE TABLE IF NOT EXISTS blob_leases (
     blob_key       TEXT PRIMARY KEY,
     holder         TEXT NOT NULL,
     expires_at_ms  INTEGER NOT NULL
   )`,
  // One row once the account was deleted. Account ids are never reused.
  `CREATE TABLE IF NOT EXISTS mailbox_closed (
     id  INTEGER PRIMARY KEY CHECK (id = 1)
   )`,
];

/**
 * Deletion-feed rows one account keeps, and deletions it may have under way.
 * A feed row exists only for a key the account stored, so a library reaches
 * this by removing a hundred thousand books, covers and fonts; past it the
 * oldest rows go (readers behind them re-verify instead), which keeps the
 * table bounded whatever a client does. A note is never pruned — dropping it
 * would hide a deletion from every reader — so a table full of notes refuses
 * new deletions instead.
 */
export const MAX_BLOB_DELETIONS = 100_000;

/**
 * How long a noted deletion may stay unsettled before the feed announces it:
 * its request is long gone, and whether it deleted anything is not known.
 * Announcing only makes devices ask again, so being wrong costs a request.
 */
export const BLOB_DELETION_GRACE_MS = 10 * 60 * 1000;

export type BlobDeletionsPage = {
  keys: string[];
  next: number;
  /** Deletions at or below this seq were pruned from the feed. */
  prunedThrough: number;
};

export class MailboxCore {
  constructor(
    private sql: SqlExec,
    private transact: SqlTransact,
    private maxBlobDeletions = MAX_BLOB_DELETIONS,
  ) {}

  ensureSchema(): void {
    this.transact(() => {
      for (const statement of SCHEMA) this.sql.exec(statement);
      // Mailboxes created before the counter existed get it backfilled ONCE —
      // the only full count this class ever runs. Every later wake-up finds
      // the row and reads exactly one.
      const meta = this.sql.exec(`SELECT event_count FROM mailbox_meta WHERE id = 1`).toArray()[0];
      if (!meta) {
        this.sql.exec(`INSERT INTO mailbox_meta (id, event_count) SELECT 1, COUNT(*) FROM events`);
      }
      this.sql.exec(
        `INSERT OR IGNORE INTO blob_deletions_meta (id, row_count, pruned_through)
         SELECT 1, COUNT(*), 0 FROM blob_deletions`,
      );
      // Deletions an earlier build left unannounced in the feed itself: noted
      // long ago, so the next reader announces them.
      const pending = this.sql.exec(`DELETE FROM blob_deletions WHERE announced = 0 RETURNING blob_key`).toArray();
      for (const row of pending) {
        this.sql.exec(`INSERT INTO blob_deletion_notes (blob_key, noted_at_ms) VALUES (?1, 0)`, String(row.blob_key));
      }
      if (pending.length > 0) {
        this.sql.exec(`UPDATE blob_deletions_meta SET row_count = row_count - ?1 WHERE id = 1`, pending.length);
      }
    });
  }

  append(events: SealedEventWire[], receivedAt: string, maxEvents = Number.MAX_SAFE_INTEGER): AppendOutcome {
    return this.transact(() => {
      if (this.closed()) return "closed";
      // One indexed lookup per distinct id (event_id is UNIQUE) — the same
      // map then answers redeliveries and in-batch duplicates below.
      const known = new Map<string, number>();
      for (const ev of events) {
        if (known.has(ev.id)) continue;
        const row = this.sql.exec(`SELECT seq FROM events WHERE event_id = ?1`, ev.id).toArray()[0];
        if (row) known.set(ev.id, Number(row.seq));
      }
      const fresh = new Set(events.filter((ev) => !known.has(ev.id)).map((ev) => ev.id));

      // Quota: refusal must be atomic — a half-appended batch whose response
      // says "full" would leave the client with events it can neither confirm
      // nor retire. A batch with nothing new is never refused: redelivering
      // what the relay already holds is not new usage, even on an account a
      // downgrade left over its cap.
      if (fresh.size > 0 && this.count() + fresh.size > maxEvents) return "full";

      const seqs: Record<string, number> = {};
      let appended = 0;
      for (const ev of events) {
        const existing = known.get(ev.id);
        if (existing !== undefined) {
          seqs[ev.id] = existing;
          continue;
        }
        // Check-then-insert, NOT `INSERT OR IGNORE`: an ignored conflict still
        // burns an AUTOINCREMENT value, so every crash-redelivery would blow
        // holes in the seq space. The DO's single-threaded execution makes the
        // lookup above and this insert race-free.
        const row = this.sql
          .exec(
            `INSERT INTO events
               (event_id, hlc_wall_ms, hlc_counter, hlc_device, envelope_json, received_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             RETURNING seq`,
            ev.id,
            ev.hlc.wallMs,
            ev.hlc.counter,
            ev.hlc.deviceId,
            JSON.stringify(ev),
            receivedAt,
          )
          .toArray()[0];
        const seq = Number(row?.seq);
        known.set(ev.id, seq);
        seqs[ev.id] = seq;
        appended += 1;
      }
      if (appended > 0) {
        this.sql.exec(`UPDATE mailbox_meta SET event_count = event_count + ?1 WHERE id = 1`, appended);
      }
      return { seqs, appended };
    });
  }

  listAfter(after: number, limit: number): { events: SealedEventWire[]; next: number; seqs: number[] } {
    const rows = this.sql
      .exec(`SELECT seq, envelope_json FROM events WHERE seq > ?1 ORDER BY seq LIMIT ?2`, after, limit)
      .toArray();
    const events = rows.map((row) => JSON.parse(String(row.envelope_json)) as SealedEventWire);
    const seqs = rows.map((row) => Number(row.seq));
    const next = rows.length > 0 ? seqs[seqs.length - 1] : after;
    return { events, next, seqs };
  }

  /** Known ids → seq. One indexed lookup per id (event_id is UNIQUE); the
   *  DO's single-threaded execution keeps the batch consistent. */
  lookup(ids: string[]): Record<string, number> {
    const seqs: Record<string, number> = {};
    for (const id of ids) {
      const row = this.sql.exec(`SELECT seq FROM events WHERE event_id = ?1`, id).toArray()[0];
      if (row) seqs[id] = Number(row.seq);
    }
    return seqs;
  }

  /** Stored events — one counter row, never a scan of `events`. */
  count(): number {
    return Number(this.sql.exec(`SELECT event_count FROM mailbox_meta WHERE id = 1`).toArray()[0]?.event_count ?? 0);
  }

  /** MAX over the INTEGER PRIMARY KEY is a single b-tree seek, not a scan. */
  maxSeq(): number {
    return Number(this.sql.exec(`SELECT COALESCE(MAX(seq), 0) AS s FROM events`).toArray()[0]?.s ?? 0);
  }

  /** Whether the account behind this mailbox was deleted. */
  private closed(): boolean {
    return this.sql.exec(`SELECT id FROM mailbox_closed WHERE id = 1`).toArray().length > 0;
  }

  /** Write `key`'s feed row with a fresh seq, pruning the oldest row when the
   *  feed is at its cap. */
  private announceBlobDeletion(key: string, deletedAt: string): void {
    const removed = this.sql.exec(`DELETE FROM blob_deletions WHERE blob_key = ?1 RETURNING seq`, key).toArray();
    if (removed.length === 0) {
      if (this.blobDeletionCount() < this.maxBlobDeletions) {
        this.sql.exec(`UPDATE blob_deletions_meta SET row_count = row_count + 1 WHERE id = 1`);
      } else {
        const oldest = this.sql
          .exec(`DELETE FROM blob_deletions WHERE seq = (SELECT MIN(seq) FROM blob_deletions) RETURNING seq`)
          .toArray()[0];
        this.sql.exec(
          `UPDATE blob_deletions_meta SET pruned_through = MAX(pruned_through, ?1) WHERE id = 1`,
          Number(oldest?.seq ?? 0),
        );
      }
    }
    this.sql.exec(`INSERT INTO blob_deletions (blob_key, announced, deleted_at) VALUES (?1, 1, ?2)`, key, deletedAt);
  }

  /**
   * A request is about to delete `key`: note it, before it looks at the shelf
   * — an upload landing after the look would be deleted unannounced. Returns
   * the note, or null when too many deletions are under way; the caller must
   * then delete nothing, since it could not be announced.
   */
  noteBlobDeletion(key: string, nowMs: number): number | null {
    return this.transact(() => {
      if (this.closed()) return null;
      this.announceLeftovers(nowMs);
      const notes = Number(this.sql.exec(`SELECT COUNT(*) AS n FROM blob_deletion_notes`).toArray()[0]?.n ?? 0);
      if (notes >= this.maxBlobDeletions) return null;
      const row = this.sql
        .exec(`INSERT INTO blob_deletion_notes (blob_key, noted_at_ms) VALUES (?1, ?2) RETURNING id`, key, nowMs)
        .toArray()[0];
      return Number(row?.id);
    });
  }

  /**
   * The deletion that wrote `note` is over. It is announced when it `deleted`
   * something; when it found nothing, only if another deletion of the key was
   * noted and not settled — the one this may be the retry of. Deleting a key
   * the relay never held leaves no row.
   */
  settleBlobDeletion(note: number, key: string, deleted: boolean, nowMs: number): void {
    this.transact(() => {
      this.sql.exec(`DELETE FROM blob_deletion_notes WHERE id = ?1`, note);
      if (this.closed()) return;
      const unsettled = () =>
        this.sql.exec(`SELECT id FROM blob_deletion_notes WHERE blob_key = ?1 LIMIT 1`, key).toArray().length > 0;
      if (deleted || unsettled()) this.announceBlobDeletion(key, new Date(nowMs).toISOString());
    });
  }

  /** Announce the deletions whose requests died before they settled them. */
  private announceLeftovers(nowMs: number): void {
    const left = this.sql
      .exec(
        `DELETE FROM blob_deletion_notes WHERE noted_at_ms <= ?1 RETURNING blob_key`,
        nowMs - BLOB_DELETION_GRACE_MS,
      )
      .toArray();
    for (const key of new Set(left.map((row) => String(row.blob_key)))) {
      this.announceBlobDeletion(key, new Date(nowMs).toISOString());
    }
  }

  /**
   * Take `key`'s lease for `holder` until `untilMs`; false while another
   * holds it. The object store has no transactions, so whoever checks one
   * version's parts, swaps it in and sweeps the others does so alone.
   */
  leaseBlob(key: string, holder: string, nowMs: number, untilMs: number): boolean {
    return this.transact(() => {
      if (this.closed()) return false;
      this.sql.exec(`DELETE FROM blob_leases WHERE expires_at_ms <= ?1`, nowMs);
      if (this.sql.exec(`SELECT holder FROM blob_leases WHERE blob_key = ?1`, key).toArray().length > 0) return false;
      this.sql.exec(
        `INSERT INTO blob_leases (blob_key, holder, expires_at_ms) VALUES (?1, ?2, ?3)`,
        key,
        holder,
        untilMs,
      );
      return true;
    });
  }

  /** Give `key`'s lease back, if `holder` still has it. */
  releaseBlobLease(key: string, holder: string): void {
    this.sql.exec(`DELETE FROM blob_leases WHERE blob_key = ?1 AND holder = ?2`, key, holder);
  }

  /** A page of announced deletions in seq order — a primary-key range read —
   *  after announcing the ones left behind by requests that died. */
  blobDeletionsAfter(after: number, limit: number, nowMs: number): BlobDeletionsPage {
    this.transact(() => this.announceLeftovers(nowMs));
    const rows = this.sql
      .exec(`SELECT seq, blob_key FROM blob_deletions WHERE seq > ?1 ORDER BY seq LIMIT ?2`, after, limit)
      .toArray();
    const keys = rows.map((row) => String(row.blob_key));
    const next = rows.length > 0 ? Number(rows[rows.length - 1].seq) : after;
    const meta = this.sql.exec(`SELECT pruned_through FROM blob_deletions_meta WHERE id = 1`).toArray()[0];
    return { keys, next, prunedThrough: Number(meta?.pruned_through ?? 0) };
  }

  /** Feed rows held — one counter row, never a scan. */
  blobDeletionCount(): number {
    return Number(this.sql.exec(`SELECT row_count FROM blob_deletions_meta WHERE id = 1`).toArray()[0]?.row_count ?? 0);
  }

  /** The account is deleted: forget everything, and take nothing more — a
   *  request let in before the deletion can still arrive after it. */
  wipe(): void {
    this.transact(() => {
      this.sql.exec(`INSERT OR IGNORE INTO mailbox_closed (id) VALUES (1)`);
      this.sql.exec(`DELETE FROM blob_deletion_notes`);
      this.sql.exec(`DELETE FROM blob_leases`);
      this.sql.exec(`DELETE FROM events`);
      this.sql.exec(`UPDATE mailbox_meta SET event_count = 0 WHERE id = 1`);
      this.sql.exec(`DELETE FROM blob_deletions`);
      this.sql.exec(`UPDATE blob_deletions_meta SET row_count = 0, pruned_through = 0 WHERE id = 1`);
    });
  }
}
