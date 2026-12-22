/**
 * Test harness: the relay's real storage logic over bun:sqlite. The account
 * store runs the SAME SQL as D1 (through a D1-shaped adapter), each mailbox
 * IS the Durable Object behind its production stub adapter, and the D1
 * migration file is applied verbatim — so the suite exercises production SQL,
 * not a fake.
 * Only R2 is substituted with a Map, whose contract is trivial.
 */
import { Database } from "bun:sqlite";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { SqlAccountStore, type D1Like } from "../src/account-store";
import type { AiModel } from "../src/ai-proxy";
import { SqlAiUsageStore } from "../src/ai-usage-store";
import { AccountMailbox, stubMailbox } from "../src/do-mailbox";
import { MAX_BLOB_DELETIONS, MailboxCore, type SqlExec, type SqlTransact } from "../src/mailbox-core";
import { SqlReportStore } from "../src/report-store";
import { SqlRateLimitStore } from "../src/rate-limit-store";
import {
  DEFAULT_CONFIG,
  type BlobStore,
  type Mailbox,
  type OAuthProvider,
  type RelayConfig,
  type RelayPorts,
} from "../src/ports";
import { createRelayHandler, tokenHash } from "../src/router";

const MIGRATIONS_DIR = join(import.meta.dir, "../migrations");
const MIGRATIONS = await Promise.all(
  readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => Bun.file(join(MIGRATIONS_DIR, name)).text()),
);

/** Applies the relay's D1 migrations to `db`. */
export function migrate(db: Database): void {
  for (const migration of MIGRATIONS) db.exec(migration);
}

/** A D1 database over bun:sqlite, as the relay's stores bind it. */
export function d1Over(db: Database): D1Like {
  return {
    prepare: (sql) => ({
      bind: (...values) => ({
        first: async <T>() => (db.query(sql).get(...(values as never[])) as T) ?? null,
        run: async () => {
          db.query(sql).run(...(values as never[]));
        },
        all: async <T>() => ({ results: db.query(sql).all(...(values as never[])) as T[] }),
      }),
    }),
  };
}

export function sqlOver(db: Database): SqlExec {
  return {
    // The DO's sql.exec() runs EAGERLY (toArray just reads the cursor) — the
    // adapter must match, or DDL statements whose rows nobody reads never run.
    exec: (query, ...bindings) => {
      const rows = db.query(query).all(...(bindings as never[])) as Record<string, unknown>[];
      return { toArray: () => rows };
    },
  };
}

/** bun:sqlite's transaction wrapper in the DO's `transactionSync` shape. */
export function transactOver(db: Database): SqlTransact {
  return (fn) => db.transaction(fn)();
}

/** A mailbox over its own in-memory database, schema applied — one DO's worth. */
export function newMailboxCore(maxBlobDeletions?: number): MailboxCore {
  const db = new Database(":memory:");
  const core = new MailboxCore(sqlOver(db), transactOver(db), maxBlobDeletions);
  core.ensureSchema();
  return core;
}

/**
 * An account's mailbox as production reaches it: the Durable Object itself
 * (`AccountMailbox`, over its own SQLite) behind the stub adapter the Worker
 * binds (`stubMailbox`), so every route between the two runs in the suite.
 *
 * Only the doorbell is stood in for: the object answers `watch` with a
 * WebSocket upgrade (101), which a plain `Response` cannot express outside the
 * Workers runtime. The stand-in records which account's doorbell the router
 * opened, for which session, and which sessions' sockets it was told to close,
 * and answers 200; the router's contract under test is who gets in and who is
 * put out, not the socket itself.
 */
function objectMailbox(
  db: Database,
  onWatch: (sessionId: string | null) => void,
  onDrop: (sessionId: string) => void,
): Mailbox {
  const object = new AccountMailbox({
    storage: { sql: sqlOver(db), transactionSync: transactOver(db) },
    blockConcurrencyWhile: (fn) => void fn(),
    acceptWebSocket: () => {},
    getWebSockets: () => [],
  });
  return {
    ...stubMailbox({ fetch: (input, init) => object.fetch(new Request(input, init)) }),
    watch: async (_req, sessionId) => {
      onWatch(sessionId);
      return new Response(null, { status: 200 });
    },
    dropWatchers: async (sessionId) => {
      onDrop(sessionId);
    },
  };
}

/** Injected shelf outages: a matching put rejects without storing anything. */
type BlobFaults = { failPut: ((key: string) => boolean) | null };

type StoredObject = { bytes: Uint8Array; upload: string | null; uploadedMs: number };

function memoryBlobStore(faults: BlobFaults, now: () => number, objects = new Map<string, StoredObject>()): BlobStore {
  const path = (accountId: string, key: string) => `${accountId}/${key}`;
  return {
    async put(accountId, key, bytes, upload) {
      if (faults.failPut?.(key)) throw new Error(`injected blob put failure for ${key}`);
      objects.set(path(accountId, key), { bytes, upload: upload ?? null, uploadedMs: now() });
    },
    async get(accountId, key) {
      const object = objects.get(path(accountId, key));
      return object ? { bytes: object.bytes, upload: object.upload } : null;
    },
    async head(accountId, key) {
      return objects.get(path(accountId, key))?.bytes.length ?? null;
    },
    async stat(accountId, key) {
      const object = objects.get(path(accountId, key));
      return object ? { size: object.bytes.length, upload: object.upload } : null;
    },
    async list(accountId, prefix) {
      const root = `${accountId}/`;
      return [...objects.entries()]
        .filter(([name]) => name.startsWith(`${root}${prefix}`))
        .map(([name, object]) => ({
          key: name.slice(root.length),
          size: object.bytes.length,
          uploadedMs: object.uploadedMs,
        }));
    },
    async delete(accountId, key) {
      const existing = objects.get(path(accountId, key));
      objects.delete(path(accountId, key));
      return existing?.bytes.length ?? 0;
    },
    async wipe(accountId) {
      for (const key of [...objects.keys()]) {
        if (key.startsWith(`${accountId}/`)) objects.delete(key);
      }
    },
  };
}

export function makeRelay(
  config: Partial<RelayConfig> = {},
  oauthProviders: Record<string, OAuthProvider> = {},
  ai: { models?: AiModel[]; fetch?: typeof fetch } = {},
  stripe: RelayPorts["stripe"] = null,
  magicLink: RelayPorts["magicLink"] = null,
) {
  const db = new Database(":memory:");
  migrate(db);
  let nowMs = 1_755_000_000_000;
  const mailboxes = new Map<string, Mailbox>();
  /** Each account's Durable Object storage. */
  const mailboxDbs = new Map<string, Database>();
  /** Account ids whose doorbell socket the router opened, in order. */
  const watchOpens: string[] = [];
  /** The session each of those sockets belongs to, in the same order. */
  const watchSessions: (string | null)[] = [];
  /** Sessions whose sockets the router closed (their device was signed out). */
  const watchDrops: string[] = [];
  const reportPayloads = new Map<string, Uint8Array>();
  const background: Promise<unknown>[] = [];
  const blobFaults: BlobFaults = { failPut: null };
  /** The R2 stand-in's objects, by `<accountId>/<storage key>`. */
  const storedObjects = new Map<string, StoredObject>();
  // The Rate Limiting binding's contract: a fixed window per key. Unlimited
  // unless a test sets a budget.
  let accountRequestLimit = Number.POSITIVE_INFINITY;
  const accountRequests = new Map<string, number>();
  const ports: RelayPorts = {
    accounts: new SqlAccountStore(d1Over(db)),
    rateLimits: new SqlRateLimitStore(d1Over(db)),
    accountLimiter: {
      periodSeconds: 60,
      allow: async (accountId) => {
        const key = `${accountId}@${Math.floor(nowMs / 60_000)}`;
        const count = (accountRequests.get(key) ?? 0) + 1;
        accountRequests.set(key, count);
        return count <= accountRequestLimit;
      },
    },
    reports: new SqlReportStore(d1Over(db), {
      put: async (id, payload) => {
        reportPayloads.set(id, payload);
      },
    }),
    mailboxFor(accountId) {
      let mailbox = mailboxes.get(accountId);
      if (!mailbox) {
        const mailboxDb = new Database(":memory:");
        mailboxDbs.set(accountId, mailboxDb);
        mailbox = objectMailbox(
          mailboxDb,
          (sessionId) => {
            watchOpens.push(accountId);
            watchSessions.push(sessionId);
          },
          (sessionId) => watchDrops.push(sessionId),
        );
        mailboxes.set(accountId, mailbox);
      }
      return mailbox;
    },
    blobs: memoryBlobStore(blobFaults, () => nowMs, storedObjects),
    aiUsage: new SqlAiUsageStore(d1Over(db)),
    aiModels: ai.models ?? [],
    aiFetch: ai.fetch,
    stripe,
    magicLink,
    oauthProviders,
    config: { ...DEFAULT_CONFIG, echoMagicToken: true, ...config },
    now: () => nowMs,
    waitUntil: (promise) => {
      background.push(promise);
    },
  };
  return {
    handle: createRelayHandler(ports),
    advance(ms: number) {
      nowMs += ms;
    },
    /** Authenticated requests one account may make per 60 s window. */
    limitAccountRequests(perMinute: number) {
      accountRequestLimit = perMinute;
    },
    /** Await the accounting writes a streamed AI response left behind. */
    async settleBackground() {
      await Promise.all(background.splice(0));
    },
    rateWindowRows(bucket: string): number {
      const row = db.query(`SELECT COUNT(*) AS count FROM rate_windows WHERE bucket = ?1`).get(bucket) as {
        count: number;
      };
      return Number(row.count);
    },
    reportPayloads,
    watchOpens,
    watchSessions,
    watchDrops,
    /** A session row as stored — what the device list reads. */
    sessionRow(id: string) {
      return db
        .query(`SELECT id, device_name, device_platform, created_at, last_seen_at FROM sessions WHERE id = ?1`)
        .get(id) as {
        id: string;
        device_name: string | null;
        device_platform: string | null;
        created_at: string;
        last_seen_at: string | null;
      } | null;
    },
    /** Unexpired or not, the watch and billing tickets a session minted. */
    ticketRows(sessionId: string): number {
      const row = db.query(`SELECT COUNT(*) AS count FROM watch_tickets WHERE session_id = ?1`).get(sessionId) as {
        count: number;
      };
      return Number(row.count);
    },
    /** Fill an account's deletion feed to its cap, with deletions still pending. */
    fillBlobDeletionFeed(accountId: string) {
      ports.mailboxFor(accountId);
      mailboxDbs.get(accountId)!.query(`UPDATE blob_deletions_meta SET row_count = ?1`).run(MAX_BLOB_DELETIONS);
    },
    /** The keys of every blob the shelf holds for an account. */
    async blobKeys(accountId: string): Promise<string[]> {
      return (await ports.blobs.list(accountId, "")).map((object) => object.key);
    },
    /** Events an account's mailbox holds, read from its storage. */
    mailboxEventRows(accountId: string): number {
      const row = mailboxDbs.get(accountId)?.query(`SELECT COUNT(*) AS count FROM events`).get() as
        | { count: number }
        | undefined;
      return row?.count ?? 0;
    },
    /** Rows in an account's deletion feed, announced or not. */
    blobDeletionRows(accountId: string): number {
      const row = mailboxDbs.get(accountId)?.query(`SELECT COUNT(*) AS count FROM blob_deletions`).get() as
        | { count: number }
        | undefined;
      return row?.count ?? 0;
    },
    /**
     * Put an account back in the shape a relay before the reading-data
     * ledger left it: one shared counter holding every stored byte, not split.
     */
    rewindToSharedLedger(accountId: string) {
      db.query(
        `UPDATE accounts SET blob_bytes_used = blob_bytes_used + record_bytes_used,
                             record_bytes_used = 0, record_ledger_split = 0 WHERE id = ?1`,
      ).run(accountId);
    },
    /** Whether an account's two storage ledgers have been split. */
    ledgerSplit(accountId: string): boolean {
      const row = db.query(`SELECT record_ledger_split AS split FROM accounts WHERE id = ?1`).get(accountId) as {
        split: number;
      };
      return row.split === 1;
    },
    /**
     * One account's shelf as R2 holds it, by storage key (a part is
     * `<key>#<upload>#<i>`, or `<key>#<i>` in place): what a client's suite
     * inspects, and where it injects storage faults (an object lost or
     * corrupted on the shelf) that no request can cause.
     */
    shelf(accountId: string) {
      const prefix = `${accountId}/`;
      return {
        get: (key: string) => storedObjects.get(prefix + key)?.bytes,
        has: (key: string) => storedObjects.has(prefix + key),
        delete: (key: string) => storedObjects.delete(prefix + key),
        /** Replace an object's bytes in place, keeping its version tag. */
        corrupt(key: string, bytes: Uint8Array) {
          const object = storedObjects.get(prefix + key);
          if (!object) throw new Error(`no stored object ${key}`);
          storedObjects.set(prefix + key, { ...object, bytes });
        },
        keys: () =>
          [...storedObjects.keys()].filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length)),
      };
    },
    /**
     * End a session on the relay's side, as an expiry or a sign-out from
     * another device does: its next request answers 401. Unlike a logout
     * request it spends none of the account's request budget.
     */
    async endSession(token: string) {
      db.query(`DELETE FROM sessions WHERE token_hash = ?1`).run(await tokenHash(token));
    },
    /** Events an account's mailbox holds. */
    mailboxCount(accountId: string): number {
      return mailboxCores.get(accountId)?.count() ?? 0;
    },
    /** Make blob puts whose key matches reject (null restores the shelf). */
    failBlobPuts(matches: ((key: string) => boolean) | null) {
      blobFaults.failPut = matches;
    },
  };
}

type Handle = (req: Request) => Promise<Response>;

const BASE = "https://relay.test";

export function post(path: string, body: unknown, session?: string): Request {
  return new Request(`${BASE}${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: session ? { authorization: `Bearer ${session}` } : {},
  });
}

export function get(path: string, session?: string): Request {
  return new Request(`${BASE}${path}`, {
    headers: session ? { authorization: `Bearer ${session}` } : {},
  });
}

export function putBytes(path: string, bytes: Uint8Array, session: string): Request {
  return new Request(`${BASE}${path}`, {
    method: "PUT",
    body: bytes,
    headers: { authorization: `Bearer ${session}` },
  });
}

export function head(path: string, session: string): Request {
  return new Request(`${BASE}${path}`, {
    method: "HEAD",
    headers: { authorization: `Bearer ${session}` },
  });
}

export function put(path: string, body: unknown, session: string): Request {
  return new Request(`${BASE}${path}`, {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { authorization: `Bearer ${session}`, "content-type": "application/json" },
  });
}

export function del(path: string, session: string): Request {
  return new Request(`${BASE}${path}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${session}` },
  });
}

/** Full magic-link round trip in echo mode; `device` labels the new session. */
export async function login(handle: Handle, email: string, device?: unknown) {
  const requested = await handle(post("/v1/auth/request", { email }));
  const { devToken } = (await requested.json()) as { devToken: string };
  const verified = await handle(
    post("/v1/auth/verify", device === undefined ? { token: devToken } : { token: devToken, device }),
  );
  return (await verified.json()) as {
    session: string;
    accountId: string;
    email: string;
    keys: { kdfSalt: string; keyCheck: string } | null;
  };
}

let eventCounter = 0;

/** A fabricated sealed envelope — the relay must treat ciphertext as opaque. */
export function sealed(id?: string, wallMs = 1_755_000_000_000) {
  eventCounter += 1;
  return {
    id: id ?? `evt-${eventCounter}`,
    hlc: { wallMs, counter: eventCounter, deviceId: "device-test" },
    v: 1 as const,
    nonce: "bm9uY2Vfbm9uY2Vfbm9uY2VfMjRi",
    ciphertext: "b3BhcXVlLWJ5dGVz",
  };
}
