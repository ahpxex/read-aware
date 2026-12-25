/**
 * The relay's seams. Every handler in router.ts runs against these interfaces;
 * the Worker entry (index.ts) binds them to D1 / Durable Objects / R2, and the
 * tests bind the SAME sql-backed cores to bun:sqlite — so what the suite
 * exercises is the real storage logic, not a parallel in-memory fiction.
 */
import {
  STAFF_LIMITS,
  SYNC_MAX_EVENT_BYTES,
  syncPlan,
  type DeviceLabel,
  type DevicePlatform,
  type SealedEventWire,
  type SyncBlobLedger,
  type SnapshotMeta,
  type SyncKeyMaterial,
  type SyncTier,
  type SyncTierLimits,
} from "@read-aware/core";
import type { AiModel } from "./ai-proxy";
import type { RelayLang } from "./i18n";
import type { BlobDeletionsPage } from "./mailbox-core";
import type { RateLimitStore } from "./rate-limit-store";

export const ACCOUNT_TIERS: readonly SyncTier[] = ["free", "sync", "pro", "max", "staff"];

export const isAccountTier = (v: unknown): v is SyncTier =>
  typeof v === "string" && (ACCOUNT_TIERS as readonly string[]).includes(v);

export type Account = {
  id: string;
  email: string;
  keys: SyncKeyMaterial | null;
  /** The files ledger: book files, covers, fonts (core `syncBlobLedger`). */
  blobBytesUsed: number;
  /** The reading-data ledger: event bodies and published checkpoints. */
  recordBytesUsed: number;
  /** False for an account that predates the reading-data ledger and still
   *  counts that data in `blobBytesUsed` until `splitRecordLedger` runs. */
  recordLedgerSplit: boolean;
  /** As stored — resolve through `resolveTier` before reading quotas off it. */
  tier: SyncTier;
  tierExpiresAtMs: number | null;
  /** Linked at first checkout; subscription webhooks find the account by it. */
  stripeCustomerId: string | null;
  createdAt: string;
};

/**
 * The stored tier, downgraded to `free` once its expiry passes. Enforcement
 * is write-time only: an over-quota downgraded account keeps pulling and
 * reading forever — the relay never deletes data on its own, new pushes are
 * refused. Room comes back as the account's devices delete blobs no book,
 * cover or font names any more (DELETE /v1/blobs; apps/web blob-reclaim.ts).
 */
export function resolveTier(account: Pick<Account, "tier" | "tierExpiresAtMs">, nowMs: number): SyncTier {
  if (account.tier === "free") return "free";
  if (account.tierExpiresAtMs !== null && account.tierExpiresAtMs <= nowMs) return "free";
  return account.tier;
}

/**
 * Tier → quota mapping — code, not rows, so changing a tier's quotas is a
 * deploy, never a data migration. `free` reads the (env-overridable) config
 * baseline; paid tiers are fixed here. null = unlimited.
 *
 * Numbers, with the bill math that justifies them (R2 ≈ $0.015/GB-month):
 * - sync ($5/month): pro's data quotas with zero AI — the plan for BYOK
 *   users who want multi-device sync and already hold their own LLM key.
 *   Worst case ≈ $0.15/month of storage; ~97% margin.
 * - pro: 10 GiB of books + 2.5M events — effectively "your whole library",
 *   worst case ≈ $0.15/month/account of storage.
 * - max: 100 GiB + 25M events — an order of magnitude of headroom,
 *   worst case ≈ $1.50/month/account.
 * - staff: internal accounts, unmetered.
 * Storage is two ledgers (core `syncBlobLedger`): the plan's FILE storage
 * above, and reading data — event bodies and checkpoints — under
 * maxAccountRecordBytes, a fair-use ceiling on every plan (1 GiB free, the
 * file quota's size on paid) so a library that fills its files never stops
 * notes or chats from syncing. Both at the ceiling, sync's worst case is
 * ≈ $0.30/month.
 * The relay cannot read reading data any more than files, so the reading-data
 * ceiling is priced as if a modified client filled it with anything: on free,
 * 1 GiB ≈ $0.015/month per account at the ceiling, 1000 such accounts ≈
 * $15/month. What the relay can check narrows what fits under it (router.ts
 * "Reading-data provenance"): an event body is named by its event id's hash
 * and holds at most SYNC_MAX_EVENT_BODY_BYTES; checkpoints live only in an
 * account's few published slots, and an upload no publish claims is swept.
 * The event ceiling's worst case is DO storage: 2.5M records of at most
 * SYNC_MAX_EVENT_BYTES (64 KiB) is ≈ 160 GB ≈ $32/month (DO SQLite ≈
 * $0.20/GB-month), the same exposure the data plans carry; typical records
 * are well under 1 KiB, and the per-account request budget (1,200
 * requests/minute) paces any fill.
 * Per-file stays 100 MB on every paid tier: the Worker buffers uploads and
 * Cloudflare caps request bodies at 100 MB on non-enterprise plans anyway —
 * raising it needs multipart upload work, not a bigger constant.
 *
 * Events: free carries the data plans' 2.5M (max 25M). Reading data is not
 * what the ladder sells, so the free ceiling is a fair-use bound, not a
 * product limit; each record is at most SYNC_MAX_EVENT_BYTES, and the
 * per-account request budget (AccountRequestLimiter) paces how fast any
 * account can fill it.
 *
 * aiMonthlyCredits is the bundled-AI budget (1 credit = $0.001; ai-proxy.ts):
 * free = 0 — bundled AI is a paid feature, BYOK is always available; an
 * open-source client base with a free LLM allowance is a bill nobody can
 * bound. pro 5,000 ≈ 1,200+ DeepSeek-Flash turns/month; max 30,000. Against
 * the decided pricing (pro $20, max $50 — 2026-08-19) the metering ceilings
 * leave hard worst-case margins of $15 and $20: even an account that burns
 * its budget to the last credit is profitable.
 */
export function quotasForTier(tier: SyncTier, config: RelayConfig): SyncTierLimits {
  // The free plan's caps are per-deployment (env overrides on RelayConfig);
  // every paid plan reads the shared catalog the app compares plans from.
  if (tier === "free") {
    return {
      ...syncPlan("free").limits,
      maxBlobBytes: config.maxBlobBytes,
      maxAccountBlobBytes: config.maxAccountBlobBytes,
      maxAccountRecordBytes: config.maxAccountRecordBytes,
      maxAccountEvents: config.maxAccountEvents,
    };
  }
  if (tier === "staff") return STAFF_LIMITS;
  return syncPlan(tier).limits;
}

/** A live session, as the authentication gate reads it. */
export type Session = {
  id: string;
  accountId: string;
  /** ISO; when the session last reached the relay (see touchSession). */
  lastSeenAt: string | null;
};

/** One row of the account's device list. */
export type DeviceSession = {
  id: string;
  name: string | null;
  platform: DevicePlatform | null;
  createdAt: string;
  lastSeenAt: string;
};

export interface AccountStore {
  findOrCreateByEmail(email: string, now: string): Promise<Account>;
  get(id: string): Promise<Account | null>;
  /** Set-once: the first device publishes, everyone else reads. */
  setKeys(id: string, keys: SyncKeyMaterial): Promise<"set" | "already-set">;
  putMagicToken(tokenHash: string, email: string, expiresAtMs: number, now: string): Promise<void>;
  /** Atomic single-use redemption; null = unknown, spent, or expired. */
  consumeMagicToken(tokenHash: string, nowMs: number): Promise<string | null>;
  putOauthState(
    stateHash: string,
    provider: string,
    client: OAuthClientKind,
    lang: string,
    expiresAtMs: number,
    now: string,
  ): Promise<void>;
  /** Single-use; returns what the state was minted for, or null. */
  consumeOauthState(
    stateHash: string,
    nowMs: number,
  ): Promise<{ provider: string; client: OAuthClientKind; lang: string } | null>;
  /** Mint a signed-in device's session; returns its public id. */
  putSession(tokenHash: string, accountId: string, now: string, device: DeviceLabel | null): Promise<string>;
  session(tokenHash: string): Promise<Session | null>;
  /** Record that the session reached the relay at `now` (callers throttle). */
  touchSession(tokenHash: string, now: string): Promise<void>;
  /** Rename the session's device; returns the updated row. */
  labelSession(tokenHash: string, device: DeviceLabel): Promise<DeviceSession | null>;
  /** The account's devices, most recently seen first. */
  listSessions(accountId: string): Promise<DeviceSession[]>;
  /**
   * End the account's session `id` and spend the tickets it minted. Returns
   * false when the account holds no session with that id — another
   * account's id is "not found" too, never revocable.
   */
  deleteSessionById(accountId: string, id: string): Promise<boolean>;
  /**
   * One-shot doorbell-socket ticket (the session must never ride in a URL),
   * bound to the session that minted it so signing that device out spends it.
   */
  putWatchTicket(tokenHash: string, accountId: string, expiresAtMs: number, sessionId: string): Promise<void>;
  /** Atomic single-use redemption; null = unknown, spent, or expired.
   *  `sessionId` is null for a ticket minted before tickets named sessions. */
  consumeWatchTicket(tokenHash: string, nowMs: number): Promise<{ accountId: string; sessionId: string | null } | null>;
  /** Non-consuming lookup (billing tickets — valid until expiry, so a
   * cancelled checkout retries with its account binding intact). */
  ticketAccount(tokenHash: string, nowMs: number): Promise<string | null>;
  /** Move one storage ledger (files or records) by `delta`; returns its new
   *  total. Clamped at zero (deletes never go negative). */
  adjustStoredBytes(id: string, ledger: SyncBlobLedger, delta: number): Promise<number>;
  /**
   * Move `recordBytes` — what the shelf holds under the reading-data
   * prefixes — from the files ledger to the reading-data ledger, once: only
   * an account not split yet is changed. False when it already was.
   */
  splitRecordLedger(id: string, recordBytes: number): Promise<boolean>;
  /**
   * The tier write seam, admin flavor — keyed by email, that is how an
   * operator identifies an account. Returns the updated account, or null
   * when no account has that email.
   */
  setTierByEmail(email: string, tier: SyncTier, tierExpiresAtMs: number | null): Promise<Account | null>;
  /** The same seam, webhook flavor — the billing handler already holds the id. */
  setTierById(id: string, tier: SyncTier, tierExpiresAtMs: number | null): Promise<void>;
  setStripeCustomer(id: string, customerId: string): Promise<void>;
  findByStripeCustomer(customerId: string): Promise<Account | null>;
  deleteAccount(id: string): Promise<void>;
  /** The published checkpoint for a client schema version, if any. */
  getSnapshot(accountId: string, schemaVersion: number): Promise<SnapshotMeta | null>;
  /** Write the (account, schemaVersion) row over an older checkpoint, or the
   *  same one again. False, and nothing written, when it holds another that
   *  is at least as recent. */
  putSnapshot(accountId: string, meta: SnapshotMeta): Promise<boolean>;
  /** Every published checkpoint of the account, one per schema version. */
  listSnapshots(accountId: string): Promise<SnapshotMeta[]>;
  /** Drop a schema version's row if it still names `blobKey`; false when a
   *  publish replaced it meanwhile (and its blob is no longer ours to drop). */
  deleteSnapshot(accountId: string, schemaVersion: number, blobKey: string): Promise<boolean>;
  /** Drop expired magic tokens, OAuth states, and watch tickets. Rows past
   *  their expiry were already unusable — the relay's hourly Cron Trigger
   *  calls this only to reclaim space. */
  cleanupExpired(nowMs: number): Promise<void>;
}

/** One account's numbered ciphertext mailbox. */
export interface Mailbox {
  /**
   * Event id → server_seq; known ids return their existing seq. "full" =
   * accepting the batch's NEW events would exceed `maxEvents` — refused
   * atomically, nothing appended (redelivery of known ids still succeeds).
   * "closed" = the account was deleted while this request was on its way.
   */
  append(events: SealedEventWire[], maxEvents: number): Promise<Record<string, number> | "full" | "closed">;
  /** Stored events — the usage half of the quota (`/v1/account` reporting). */
  count(): Promise<number>;
  /** A page in seq order; `seqs[i]` is `events[i]`'s server_seq. */
  listAfter(after: number, limit: number): Promise<{ events: SealedEventWire[]; next: number; seqs: number[] }>;
  /** Which of these ids the mailbox holds, with their seqs (unknown ids are
   *  simply absent from the answer). */
  lookup(ids: string[]): Promise<Record<string, number>>;
  /** The highest seq assigned so far (0 on an empty mailbox). */
  maxSeq(): Promise<number>;
  /** Note a deletion of `key` before looking at the shelf (not announced
   *  yet). Null: too many are under way, so the bytes must stay. */
  noteBlobDeletion(key: string): Promise<number | null>;
  /** The deletion `note` stands for is over: announce it when it `deleted`
   *  anything, otherwise only take the note back. */
  settleBlobDeletion(note: number, key: string, deleted: boolean): Promise<void>;
  /** Take `key`'s lease for `ms`; false while another holder has it. */
  leaseBlob(key: string, holder: string, ms: number): Promise<boolean>;
  releaseBlobLease(key: string, holder: string): Promise<void>;
  /** A page of announced deletions after `after`, in delete order. */
  blobDeletionsAfter(after: number, limit: number): Promise<BlobDeletionsPage>;
  /** Forget events and the deletion feed alike, and accept nothing more. */
  wipe(): Promise<void>;
  /**
   * Accept a WebSocket Upgrade — the change doorbell (`{type:"changed",seq}`
   * on every append) — for session `sessionId` (null: a ticket that named no
   * session). Optional: a transport without sockets omits it and the route
   * answers 501.
   */
  watch?(req: Request, sessionId: string | null): Promise<Response>;
  /** Close the doorbell sockets session `sessionId` holds — its device was
   *  signed out. Absent wherever `watch` is. */
  dropWatchers?(sessionId: string): Promise<void>;
}

export interface BlobStore {
  /** Replace `key` with `bytes`. `upload` tags a chunked blob's descriptor
   *  with the upload whose parts it names (core BLOB_UPLOAD_HEADER); without
   *  it the object carries no tag, whatever the one it replaces carried. */
  put(accountId: string, key: string, bytes: Uint8Array, upload?: string): Promise<void>;
  /** The bytes and the tag `put` stored with them, read together; null when absent. */
  get(accountId: string, key: string): Promise<{ bytes: Uint8Array; upload: string | null } | null>;
  /** Byte size without fetching the bytes; null when absent. */
  head(accountId: string, key: string): Promise<number | null>;
  /** Size and tag without fetching the bytes; null when absent. */
  stat(accountId: string, key: string): Promise<{ size: number; upload: string | null } | null>;
  /** Every object whose key starts with `prefix`, with its size and when it
   *  was last written (ms epoch). */
  list(accountId: string, prefix: string): Promise<Array<{ key: string; size: number; uploadedMs: number }>>;
  /** Returns the byte size freed (0 when the key was absent). */
  delete(accountId: string, key: string): Promise<number>;
  wipe(accountId: string): Promise<void>;
}

/**
 * User-initiated diagnostic reports (the app's "send report" flow — never
 * automatic). Metadata rows make listing and per-IP throttling queryable; the
 * payload itself is an opaque JSON document in blob storage. Reports are
 * write-only through the HTTP surface: the operator reads them with wrangler
 * (docs/development/diagnostics.md), so a scraped endpoint can leak nothing.
 */
export type DiagnosticReportMeta = {
  id: string;
  createdAt: string;
  createdAtMs: number;
  /** SHA-256 of the client IP — enough to throttle, nothing to identify. */
  ipHash: string;
  appVersion: string;
  platform: string;
  bytes: number;
};

export interface ReportStore {
  submit(meta: DiagnosticReportMeta, payload: Uint8Array): Promise<void>;
  /** Reports this ipHash has submitted since `sinceMs` — the throttle input. */
  countSince(ipHash: string, sinceMs: number): Promise<number>;
}

/**
 * The per-account request budget over the whole authenticated surface — the
 * ceiling on what one signed-in account can make the relay spend per minute
 * (DO requests, SQLite rows, D1 session reads, R2 operations), whatever its
 * client does. Backed by Cloudflare's Rate Limiting binding in production:
 * counted at the edge, no storage write per request, unlike the D1 windows
 * above, which are for exact long-window business limits.
 */
export interface AccountRequestLimiter {
  /** The binding's window, for the Retry-After a refusal carries. */
  periodSeconds: number;
  /** Count one request; false when the account is over budget this window. */
  allow(accountId: string): Promise<boolean>;
}

/** Monthly bundled-AI accounting (migrations/0007): micro-USD per account-month. */
export interface AiUsageStore {
  usedMicroUsd(accountId: string, month: string): Promise<number>;
  /** One completed request's cost — upsert-increment, monotonic. */
  add(accountId: string, month: string, microUsd: number): Promise<void>;
}

export interface MagicLinkSender {
  /** `lang` is a resolved RelayLang — the email renders in the app's locale. */
  send(email: string, token: string, lang: RelayLang): Promise<void>;
}

/**
 * How an OAuth dance finishes: "app" renders the one-time sign-in token for
 * the desktop app to paste; "web" redirects straight back into the web app
 * with the token in the fragment. Same accounts, same everything after.
 */
export type OAuthClientKind = "app" | "web";

/**
 * One OAuth identity provider. The relay only ever wants ONE fact from it — a
 * verified email address — which then feeds the same account/token machinery
 * as the magic link. Providers are ports so the flow tests with fakes.
 */
export interface OAuthProvider {
  authorizeUrl(state: string, redirectUri: string): string;
  /** Exchange the callback code for a VERIFIED email; throw on anything else. */
  exchangeCode(code: string, redirectUri: string): Promise<string>;
}

export type RelayConfig = {
  /** Dev mode: return the magic token in the response instead of emailing. */
  echoMagicToken: boolean;
  magicTokenTtlMs: number;
  /** Per sealed event, JSON-encoded. */
  maxEventBytes: number;
  /** Events per push batch. */
  maxBatch: number;
  /** Events per pull page (also the default). */
  maxPullLimit: number;
  /** Ids per `/v1/events/have` request. */
  maxHaveIds: number;
  /** Per single blob — the FREE-tier baseline (paid tiers: `quotasForTier`). */
  maxBlobBytes: number;
  /** Per free-tier account, total; null = uncapped. THE bill guard — an open-source client base
   * must never be able to run the operator's R2 bill up (docs/architecture/sync-engine.md
   * §11). Paid tiers read their own numbers from `quotasForTier`. */
  maxAccountBlobBytes: number | null;
  /** Per free-tier account, total bytes of reading data stored as blobs
   * (event bodies, published checkpoints); null = uncapped. The same bill
   * guard, sized as fair use: reading data is never what the plans sell. */
  maxAccountRecordBytes: number | null;
  /** Per free-tier account, total events in the mailbox; null = uncapped.
   * Same guard for DO storage. */
  maxAccountEvents: number | null;
  /** Bearer token for /v1/admin/* (wrangler secret); null disables the routes. */
  adminToken: string | null;
  /** Per AI proxy request body, JSON-encoded (reading contexts are big; books are not). */
  maxAiRequestBytes: number;
  /** Ceiling injected over a caller's max_tokens on the AI proxy. */
  maxAiOutputTokens: number;
  /** Where a `client=web` OAuth finish is allowed to land (no open redirect). */
  webAppOrigin: string;
  /** Local relay callbacks must open the isolated development app. */
  appLinkScheme: "readaware" | "readaware-dev";
  /**
   * The relay's own public origin, for URLs it hands to third parties (the
   * Stripe success redirect). NEVER derived from `req.url`: wrangler dev
   * rewrites the request host to the configured route's domain, so a local
   * checkout would send the buyer to production.
   */
  relayOrigin: string;
  /** Per diagnostic report, JSON-encoded (the client caps log tails well below). */
  maxReportBytes: number;
  /** Diagnostic reports per IP per rolling day — the endpoint is unauthenticated. */
  maxReportsPerIpPerDay: number;
  /** Abuse throttles (fixed windows, hashed subjects): sign-in mails per EMAIL
   *  per 15 minutes; per-IP hourly caps for sign-in, OAuth, and checkout; and
   *  per-ACCOUNT checkout caps. Window sizes are fixed in the router; the
   *  counters live in D1 (rate_windows) so they deploy and test with the code. */
  authMailPerEmailPer15Min: number;
  authRequestPerIpPerHour: number;
  oauthStartPerIpPerHour: number;
  checkoutPerIpPerHour: number;
  checkoutPerAccountPerHour: number;
};

export const DEFAULT_CONFIG: RelayConfig = {
  echoMagicToken: false,
  magicTokenTtlMs: 15 * 60 * 1000,
  // The protocol's record limit: clients send larger events as a reference
  // record plus a body blob, so this is never a cap on what can sync.
  maxEventBytes: SYNC_MAX_EVENT_BYTES,
  maxBatch: 500,
  maxPullLimit: 500,
  maxHaveIds: 2_000,
  maxBlobBytes: syncPlan("free").limits.maxBlobBytes ?? 50 * 1024 * 1024,
  // Free-tier defaults from the plan catalog: 50 MB of book files, reading
  // data under fair-use ceilings (1 GiB of event bodies and checkpoints,
  // 2.5M events). 1000 free accounts with full files ≈ 50 GB R2 ≈ $0.75/month;
  // the reading-data ceilings bound the worst case, which no reader reaches.
  // Override per deployment via env vars (MAX_ACCOUNT_BLOB_BYTES /
  // MAX_ACCOUNT_RECORD_BYTES / MAX_ACCOUNT_EVENTS). Paid tiers read their
  // quotas off the account row's tier through `quotasForTier` instead.
  maxAccountBlobBytes: syncPlan("free").limits.maxAccountBlobBytes,
  maxAccountRecordBytes: syncPlan("free").limits.maxAccountRecordBytes,
  maxAccountEvents: syncPlan("free").limits.maxAccountEvents,
  adminToken: null,
  maxAiRequestBytes: 2 * 1024 * 1024,
  maxAiOutputTokens: 32_768,
  webAppOrigin: "https://readaware.app",
  appLinkScheme: "readaware",
  relayOrigin: "https://relay.readaware.app",
  maxReportBytes: 512 * 1024,
  maxReportsPerIpPerDay: 10,
  authMailPerEmailPer15Min: 3,
  authRequestPerIpPerHour: 30,
  oauthStartPerIpPerHour: 60,
  checkoutPerIpPerHour: 10,
  checkoutPerAccountPerHour: 10,
};

/** Stripe billing wiring; null ⇒ /v1/billing/* answers 501. */
export type StripePorts = {
  secretKey: string;
  webhookSecret: string;
  /** Dedicated configuration: the Stripe account also serves other apps. */
  portalConfigurationId?: string;
  /** Injectable so tests fake api.stripe.com. */
  fetch?: typeof fetch;
};

export type RelayPorts = {
  accounts: AccountStore;
  /** Fixed-window abuse counters for the unauthenticated surfaces. */
  rateLimits: RateLimitStore;
  accountLimiter: AccountRequestLimiter;
  mailboxFor(accountId: string): Mailbox;
  blobs: BlobStore;
  reports: ReportStore;
  aiUsage: AiUsageStore;
  stripe: StripePorts | null;
  /** Catalog order matters: the first entry is the client-facing default.
   * Empty ⇒ the AI proxy answers 501 (no upstream key configured). */
  aiModels: readonly AiModel[];
  /** null + echoMagicToken=false ⇒ /v1/auth/request answers 501. No mocks. */
  magicLink: MagicLinkSender | null;
  /** Keyed by URL segment ("google", "github"). Unlisted providers 404. */
  oauthProviders: Record<string, OAuthProvider>;
  config: RelayConfig;
  now(): number;
  /** Pause between two tries; a timer unless a test orders the steps itself. */
  wait?(ms: number): Promise<void>;
  /** Upstream HTTP for the AI proxy — injectable so tests fake the LLM side. */
  aiFetch?: typeof fetch;
  /** Cloudflare's ctx.waitUntil — keeps post-stream accounting writes alive. */
  waitUntil?(promise: Promise<unknown>): void;
};
