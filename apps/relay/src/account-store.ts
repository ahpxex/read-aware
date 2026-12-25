/**
 * AccountStore over a D1-shaped database. `D1Like` is the structural subset of
 * D1's API this store uses — the Worker passes the real binding, the tests
 * pass a bun:sqlite adapter, and both run the identical SQL (RETURNING makes
 * token redemption and set-once key publishing single-statement atomic).
 *
 * Magic-link and session tokens are stored as SHA-256 hashes: a leaked
 * database yields nothing replayable.
 */
import {
  isDevicePlatform,
  type DeviceLabel,
  type SnapshotMeta,
  type SyncBlobLedger,
  type SyncKeyMaterial,
  type SyncTier,
} from "@read-aware/core";
import { isBillingPlan } from "./billing";
import {
  isAccountTier,
  type Account,
  type AccountStore,
  type AppStoreEnvironment,
  type AppStoreSubscription,
  type AppStoreSubscriptionState,
  type DeviceSession,
  type Session,
} from "./ports";

export type D1Like = {
  prepare(sql: string): {
    bind(...values: (string | number | null)[]): {
      first<T = Record<string, unknown>>(): Promise<T | null>;
      run(): Promise<unknown>;
      all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
    };
  };
};

type AccountRow = {
  id: string;
  email: string;
  kdf_salt: string | null;
  kdf_params_json: string | null;
  key_check: string | null;
  blob_bytes_used: number;
  record_bytes_used: number;
  record_ledger_split: number;
  tier: string;
  tier_expires_at_ms: number | null;
  stripe_customer_id: string | null;
  /** ACCOUNT_COLUMNS: the account's App Store subscriptions as a JSON array. */
  app_store_json: string;
  created_at: string;
};

/** An account with its App Store subscriptions, in one statement. */
const ACCOUNT_COLUMNS = `accounts.*, (
  SELECT json_group_array(json_object('environment', s.environment, 'originalTransactionId',
                                      s.original_transaction_id, 'tier', s.tier, 'expiresAtMs', s.expires_at_ms))
    FROM app_store_subscriptions s WHERE s.account_id = accounts.id
) AS app_store_json`;

/** The incoming state of a subscription (`excluded`) is no older than the stored one. */
const NEWER = `(excluded.purchased_at_ms > stored.purchased_at_ms
  OR (excluded.purchased_at_ms = stored.purchased_at_ms AND excluded.signed_at_ms >= stored.signed_at_ms))`;

/** Rows are written only through `putAppStoreSubscription`; one with an unknown
 *  tier or environment (hand-edited) grants nothing. */
function parseAppStoreSubscriptions(json: string): AppStoreSubscription[] {
  type Row = { environment: string; originalTransactionId: string; tier: string; expiresAtMs: number };
  return (JSON.parse(json) as Row[]).flatMap(({ environment, originalTransactionId, tier, expiresAtMs }) =>
    isBillingPlan(tier) && (environment === "Production" || environment === "Sandbox")
      ? [{ environment, originalTransactionId, tier, expiresAtMs: Number(expiresAtMs) }]
      : [],
  );
}

type SnapshotRow = {
  blob_key: string;
  frontier_seq: number;
  schema_version: number;
  byte_size: number;
  device_id: string;
  created_at: string;
};

type DeviceSessionRow = {
  id: string;
  device_name: string | null;
  device_platform: string | null;
  created_at: string;
  last_seen_at: string | null;
};

const DEVICE_SESSION_COLUMNS = "id, device_name, device_platform, created_at, last_seen_at";

function rowToDeviceSession(row: DeviceSessionRow): DeviceSession {
  return {
    id: row.id,
    name: row.device_name,
    // Written only through isDevicePlatform; anything else reads as unknown.
    platform: isDevicePlatform(row.device_platform) ? row.device_platform : null,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at ?? row.created_at,
  };
}

/** A session's public id: 128 random bits, hex — the same shape migration
 *  0011 gave the sessions that predate it. */
function newSessionId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function rowToSnapshot(row: SnapshotRow): SnapshotMeta {
  return {
    blobKey: row.blob_key,
    frontierSeq: Number(row.frontier_seq),
    schemaVersion: Number(row.schema_version),
    byteSize: Number(row.byte_size),
    deviceId: row.device_id,
    createdAt: row.created_at,
  };
}

function rowToAccount(row: AccountRow): Account {
  const keys: SyncKeyMaterial | null =
    row.kdf_salt !== null && row.kdf_params_json !== null && row.key_check !== null
      ? {
          kdfSalt: row.kdf_salt,
          kdfParams: JSON.parse(row.kdf_params_json),
          keyCheck: row.key_check,
        }
      : null;
  return {
    id: row.id,
    email: row.email,
    keys,
    blobBytesUsed: Number(row.blob_bytes_used),
    recordBytesUsed: Number(row.record_bytes_used),
    recordLedgerSplit: Number(row.record_ledger_split) === 1,
    // A row can only hold an unknown tier if someone hand-edited the column;
    // read it as free rather than granting quotas the code never defined.
    tier: isAccountTier(row.tier) ? row.tier : "free",
    tierExpiresAtMs: row.tier_expires_at_ms === null ? null : Number(row.tier_expires_at_ms),
    stripeCustomerId: row.stripe_customer_id,
    appStoreSubscriptions: parseAppStoreSubscriptions(row.app_store_json),
    createdAt: row.created_at,
  };
}

export class SqlAccountStore implements AccountStore {
  constructor(private db: D1Like) {}

  async findOrCreateByEmail(email: string, now: string): Promise<Account> {
    // A new account has nothing stored in the old shared ledger to split.
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO accounts (id, email, blob_bytes_used, record_ledger_split, created_at)
         VALUES (?1, ?2, 0, 1, ?3)`,
      )
      .bind(crypto.randomUUID(), email, now)
      .run();
    const row = await this.db
      .prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE email = ?1`)
      .bind(email)
      .first<AccountRow>();
    if (!row) throw new Error("relay: account row vanished after upsert");
    return rowToAccount(row);
  }

  async get(id: string): Promise<Account | null> {
    const row = await this.db
      .prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ?1`)
      .bind(id)
      .first<AccountRow>();
    return row ? rowToAccount(row) : null;
  }

  async setKeys(id: string, keys: SyncKeyMaterial): Promise<"set" | "already-set"> {
    const updated = await this.db
      .prepare(
        `UPDATE accounts SET kdf_salt = ?2, kdf_params_json = ?3, key_check = ?4
          WHERE id = ?1 AND key_check IS NULL
          RETURNING id`,
      )
      .bind(id, keys.kdfSalt, JSON.stringify(keys.kdfParams), keys.keyCheck)
      .first();
    return updated ? "set" : "already-set";
  }

  async putMagicToken(tokenHash: string, email: string, expiresAtMs: number, now: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO magic_tokens (token_hash, email, expires_at_ms, created_at)
         VALUES (?1, ?2, ?3, ?4)`,
      )
      .bind(tokenHash, email, expiresAtMs, now)
      .run();
  }

  async consumeMagicToken(tokenHash: string, nowMs: number): Promise<string | null> {
    const row = await this.db
      .prepare(
        `DELETE FROM magic_tokens WHERE token_hash = ?1 AND expires_at_ms > ?2
         RETURNING email`,
      )
      .bind(tokenHash, nowMs)
      .first<{ email: string }>();
    return row?.email ?? null;
  }

  async putWatchTicket(tokenHash: string, accountId: string, expiresAtMs: number, sessionId: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO watch_tickets (token_hash, account_id, expires_at_ms, session_id)
         VALUES (?1, ?2, ?3, ?4)`,
      )
      .bind(tokenHash, accountId, expiresAtMs, sessionId)
      .run();
  }

  /**
   * Non-consuming ticket lookup (billing tickets): the ticket stays valid
   * until expiry, so a cancelled checkout can retry with the same account
   * binding instead of silently degrading to the email-matched web flow.
   */
  async ticketAccount(tokenHash: string, nowMs: number): Promise<string | null> {
    const row = await this.db
      .prepare(`SELECT account_id FROM watch_tickets WHERE token_hash = ?1 AND expires_at_ms > ?2`)
      .bind(tokenHash, nowMs)
      .first<{ account_id: string }>();
    return row?.account_id ?? null;
  }

  async consumeWatchTicket(
    tokenHash: string,
    nowMs: number,
  ): Promise<{ accountId: string; sessionId: string | null } | null> {
    const row = await this.db
      .prepare(
        `DELETE FROM watch_tickets WHERE token_hash = ?1 AND expires_at_ms > ?2
         RETURNING account_id, session_id`,
      )
      .bind(tokenHash, nowMs)
      .first<{ account_id: string; session_id: string | null }>();
    return row ? { accountId: row.account_id, sessionId: row.session_id } : null;
  }

  async putOauthState(
    stateHash: string,
    provider: string,
    client: "app" | "web",
    lang: string,
    expiresAtMs: number,
    now: string,
  ): Promise<void> {
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO oauth_states
            (state_hash, provider, client, lang, expires_at_ms, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      )
      .bind(stateHash, provider, client, lang, expiresAtMs, now)
      .run();
  }

  async consumeOauthState(
    stateHash: string,
    nowMs: number,
  ): Promise<{ provider: string; client: "app" | "web"; lang: string } | null> {
    const row = await this.db
      .prepare(
        `DELETE FROM oauth_states WHERE state_hash = ?1 AND expires_at_ms > ?2
         RETURNING provider, client, lang`,
      )
      .bind(stateHash, nowMs)
      .first<{ provider: string; client: string; lang: string }>();
    if (!row) return null;
    return {
      provider: row.provider,
      client: row.client === "web" ? "web" : "app",
      lang: row.lang,
    };
  }

  async putSession(tokenHash: string, accountId: string, now: string, device: DeviceLabel | null): Promise<string> {
    const id = newSessionId();
    await this.db
      .prepare(
        `INSERT INTO sessions (token_hash, account_id, created_at, id, device_name, device_platform, last_seen_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?3)`,
      )
      .bind(tokenHash, accountId, now, id, device?.name ?? null, device?.platform ?? null)
      .run();
    return id;
  }

  async session(tokenHash: string): Promise<Session | null> {
    const row = await this.db
      .prepare(`SELECT id, account_id, last_seen_at FROM sessions WHERE token_hash = ?1`)
      .bind(tokenHash)
      .first<{ id: string; account_id: string; last_seen_at: string | null }>();
    return row ? { id: row.id, accountId: row.account_id, lastSeenAt: row.last_seen_at } : null;
  }

  async touchSession(tokenHash: string, now: string): Promise<void> {
    await this.db.prepare(`UPDATE sessions SET last_seen_at = ?2 WHERE token_hash = ?1`).bind(tokenHash, now).run();
  }

  async labelSession(tokenHash: string, device: DeviceLabel): Promise<DeviceSession | null> {
    const row = await this.db
      .prepare(
        `UPDATE sessions SET device_name = ?2, device_platform = ?3
          WHERE token_hash = ?1 RETURNING ${DEVICE_SESSION_COLUMNS}`,
      )
      .bind(tokenHash, device.name, device.platform)
      .first<DeviceSessionRow>();
    return row ? rowToDeviceSession(row) : null;
  }

  async listSessions(accountId: string): Promise<DeviceSession[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${DEVICE_SESSION_COLUMNS} FROM sessions WHERE account_id = ?1
          ORDER BY COALESCE(last_seen_at, created_at) DESC, created_at DESC`,
      )
      .bind(accountId)
      .all<DeviceSessionRow>();
    return results.map(rowToDeviceSession);
  }

  async deleteSessionById(accountId: string, id: string): Promise<boolean> {
    // The account is part of the match: an id from another account deletes
    // nothing, exactly like an id that never existed.
    const row = await this.db
      .prepare(`DELETE FROM sessions WHERE account_id = ?1 AND id = ?2 RETURNING id`)
      .bind(accountId, id)
      .first<{ id: string }>();
    if (!row) return false;
    await this.db.prepare(`DELETE FROM watch_tickets WHERE session_id = ?1`).bind(id).run();
    return true;
  }

  async setTierByEmail(email: string, tier: SyncTier, tierExpiresAtMs: number | null): Promise<Account | null> {
    const row = await this.db
      .prepare(
        `UPDATE accounts SET tier = ?2, tier_expires_at_ms = ?3
          WHERE email = ?1 RETURNING id`,
      )
      .bind(email, tier, tierExpiresAtMs)
      .first<{ id: string }>();
    return row ? this.get(row.id) : null;
  }

  async setTierById(id: string, tier: SyncTier, tierExpiresAtMs: number | null): Promise<void> {
    await this.db
      .prepare(`UPDATE accounts SET tier = ?2, tier_expires_at_ms = ?3 WHERE id = ?1`)
      .bind(id, tier, tierExpiresAtMs)
      .run();
  }

  async setStripeCustomer(id: string, customerId: string): Promise<void> {
    await this.db.prepare(`UPDATE accounts SET stripe_customer_id = ?2 WHERE id = ?1`).bind(id, customerId).run();
  }

  async findByStripeCustomer(customerId: string): Promise<Account | null> {
    const row = await this.db
      .prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE stripe_customer_id = ?1`)
      .bind(customerId)
      .first<AccountRow>();
    return row ? rowToAccount(row) : null;
  }

  async appStoreSubscriptionOwner(
    environment: AppStoreEnvironment,
    originalTransactionId: string,
  ): Promise<string | null> {
    const row = await this.db
      .prepare(
        `SELECT account_id FROM app_store_subscriptions
          WHERE environment = ?1 AND original_transaction_id = ?2`,
      )
      .bind(environment, originalTransactionId)
      .first<{ account_id: string }>();
    return row?.account_id ?? null;
  }

  async putAppStoreSubscription(accountId: string | null, state: AppStoreSubscriptionState): Promise<boolean> {
    // One statement decides and writes: a renewal's notification and the
    // buyer's device arrive together. Within one paid period a later copy
    // never shortens it, because a device's copy knows nothing of the grace
    // period a notification granted; only a refund does. An unowned row takes
    // the account that claims it even from an old copy, but keeps what it knows.
    await this.db
      .prepare(
        `INSERT INTO app_store_subscriptions AS stored
            (environment, original_transaction_id, account_id, tier, expires_at_ms, revoked,
             purchased_at_ms, signed_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(environment, original_transaction_id) DO UPDATE SET
            account_id = COALESCE(stored.account_id, excluded.account_id),
            tier = CASE WHEN ${NEWER} THEN excluded.tier ELSE stored.tier END,
            expires_at_ms = CASE
              WHEN NOT ${NEWER} THEN stored.expires_at_ms
              WHEN excluded.purchased_at_ms = stored.purchased_at_ms AND excluded.revoked = 0 AND stored.revoked = 0
              THEN MAX(excluded.expires_at_ms, stored.expires_at_ms) ELSE excluded.expires_at_ms END,
            revoked = CASE WHEN ${NEWER} THEN excluded.revoked ELSE stored.revoked END,
            purchased_at_ms = CASE WHEN ${NEWER} THEN excluded.purchased_at_ms ELSE stored.purchased_at_ms END,
            signed_at_ms = CASE WHEN ${NEWER} THEN excluded.signed_at_ms ELSE stored.signed_at_ms END
          WHERE stored.account_id IS NULL OR excluded.account_id IS NULL OR stored.account_id = excluded.account_id`,
      )
      .bind(
        state.environment,
        state.originalTransactionId,
        accountId,
        state.tier,
        state.expiresAtMs,
        state.revoked ? 1 : 0,
        state.purchasedAtMs,
        state.signedAtMs,
      )
      .run();
    return (await this.appStoreSubscriptionOwner(state.environment, state.originalTransactionId)) === accountId;
  }

  async adjustStoredBytes(id: string, ledger: SyncBlobLedger, delta: number): Promise<number> {
    // One fixed statement per ledger: the column name never comes from input.
    const row = await this.db
      .prepare(
        ledger === "records"
          ? `UPDATE accounts SET record_bytes_used = MAX(0, record_bytes_used + ?2)
              WHERE id = ?1 RETURNING record_bytes_used AS used`
          : `UPDATE accounts SET blob_bytes_used = MAX(0, blob_bytes_used + ?2)
              WHERE id = ?1 RETURNING blob_bytes_used AS used`,
      )
      .bind(id, delta)
      .first<{ used: number }>();
    if (!row) throw new Error("relay: unknown account in adjustStoredBytes");
    return Number(row.used);
  }

  async splitRecordLedger(id: string, recordBytes: number): Promise<boolean> {
    const row = await this.db
      .prepare(
        `UPDATE accounts SET blob_bytes_used = MAX(0, blob_bytes_used - ?2),
                             record_bytes_used = record_bytes_used + ?2,
                             record_ledger_split = 1
          WHERE id = ?1 AND record_ledger_split = 0
          RETURNING id`,
      )
      .bind(id, recordBytes)
      .first();
    return row !== null;
  }

  async deleteAccount(id: string): Promise<void> {
    await this.db.prepare(`DELETE FROM sessions WHERE account_id = ?1`).bind(id).run();
    await this.db.prepare(`DELETE FROM account_snapshots WHERE account_id = ?1`).bind(id).run();
    await this.db.prepare(`UPDATE app_store_subscriptions SET account_id = NULL WHERE account_id = ?1`).bind(id).run();
    await this.db.prepare(`DELETE FROM accounts WHERE id = ?1`).bind(id).run();
  }

  async getSnapshot(accountId: string, schemaVersion: number): Promise<SnapshotMeta | null> {
    const row = await this.db
      .prepare(
        `SELECT blob_key, frontier_seq, schema_version, byte_size, device_id, created_at
           FROM account_snapshots WHERE account_id = ?1 AND schema_version = ?2`,
      )
      .bind(accountId, schemaVersion)
      .first<SnapshotRow>();
    return row ? rowToSnapshot(row) : null;
  }

  async putSnapshot(accountId: string, meta: SnapshotMeta): Promise<boolean> {
    // One statement decides and writes: two devices publish at the same time.
    const row = await this.db
      .prepare(
        `INSERT INTO account_snapshots
            (account_id, schema_version, blob_key, frontier_seq, byte_size, device_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(account_id, schema_version) DO UPDATE SET
            blob_key = excluded.blob_key,
            frontier_seq = excluded.frontier_seq,
            byte_size = excluded.byte_size,
            device_id = excluded.device_id,
            created_at = excluded.created_at
          WHERE excluded.frontier_seq > account_snapshots.frontier_seq
             OR excluded.blob_key = account_snapshots.blob_key
         RETURNING schema_version`,
      )
      .bind(accountId, meta.schemaVersion, meta.blobKey, meta.frontierSeq, meta.byteSize, meta.deviceId, meta.createdAt)
      .first();
    return row !== null;
  }

  async listSnapshots(accountId: string): Promise<SnapshotMeta[]> {
    const { results } = await this.db
      .prepare(
        `SELECT blob_key, frontier_seq, schema_version, byte_size, device_id, created_at
           FROM account_snapshots WHERE account_id = ?1 ORDER BY schema_version DESC`,
      )
      .bind(accountId)
      .all<SnapshotRow>();
    return results.map(rowToSnapshot);
  }

  async deleteSnapshot(accountId: string, schemaVersion: number, blobKey: string): Promise<boolean> {
    const row = await this.db
      .prepare(
        `DELETE FROM account_snapshots WHERE account_id = ?1 AND schema_version = ?2 AND blob_key = ?3
         RETURNING schema_version`,
      )
      .bind(accountId, schemaVersion, blobKey)
      .first();
    return row !== null;
  }

  async cleanupExpired(nowMs: number): Promise<void> {
    await this.db.prepare(`DELETE FROM magic_tokens WHERE expires_at_ms <= ?1`).bind(nowMs).run();
    await this.db.prepare(`DELETE FROM oauth_states WHERE expires_at_ms <= ?1`).bind(nowMs).run();
    await this.db.prepare(`DELETE FROM watch_tickets WHERE expires_at_ms <= ?1`).bind(nowMs).run();
  }
}
