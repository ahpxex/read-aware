/**
 * Sync relay wire protocol — the contract between the desktop client
 * (apps/web/src/platform/sync*) and the relay Worker (apps/relay).
 *
 * The relay is a numbered ciphertext mailbox (docs/architecture/sync-engine.md): it
 * stores sealed envelopes, assigns each a per-account monotonically increasing
 * `server_seq`, and feeds them back in that order. Nothing here describes
 * event CONTENT — that is the point.
 */
import type { HlcStamp } from "./events";

/** Argon2id cost parameters; stored next to the salt, neither is secret. */
export type SyncKdfParams = {
  algo: "argon2id";
  /** Iterations. */
  t: number;
  /** Memory cost in KiB. */
  m: number;
  /** Parallelism. */
  p: number;
};

/**
 * One sealed event as it crosses the wire. The clear fields are exactly what
 * routing needs: `id` for idempotent dedup, `hlc` for merge ordering (and the
 * receiver advances its clock from it BEFORE decrypting). Everything that
 * describes behavior lives inside `ciphertext`.
 */
export type SealedEventWire = {
  id: string;
  hlc: HlcStamp;
  /**
   * Envelope version — room to rotate algorithms/keys without a flag day.
   * 1 seals the event itself. 2 seals a reference to the event's body, which
   * rides as a sealed blob because the event is larger than one record may be
   * (SYNC_MAX_EVENT_BYTES). The relay treats both as opaque records.
   */
  v: 1 | 2;
  /** 24-byte XChaCha20 nonce, base64. */
  nonce: string;
  ciphertext: string;
};

/**
 * The most one sealed event record may weigh, measured as its JSON. The relay
 * refuses a push batch holding a larger record; a client never sends one: an
 * event whose seal is larger travels as a v2 reference record plus a sealed
 * blob holding its body. Shared so client and relay cannot drift apart.
 */
export const SYNC_MAX_EVENT_BYTES = 64 * 1024;

/**
 * The account's published key material: enough for a new device to derive and
 * verify the master key from the typed passphrase, nothing an attacker can use
 * without it. Set once by the first device; immutable afterwards (changing the
 * passphrase is a re-encrypt-everything operation, v2).
 */
export type SyncKeyMaterial = {
  /** Argon2id salt, base64. */
  kdfSalt: string;
  kdfParams: SyncKdfParams;
  /** Sealed constant to verify a passphrase BEFORE pulling the whole log. */
  keyCheck: string;
};

// ── /v1/auth ─────────────────────────────────────────────────────────────────

/** `lang` is the requesting device's app locale — the email renders in it. */
export type AuthRequestBody = { email: string; lang?: string };
/** `devToken` is present only when the relay runs in echo mode (local dev). */
export type AuthRequestResponse = { ok: true; devToken?: string };

export type AuthVerifyBody = { token: string };
export type AuthVerifyResponse = {
  session: string;
  accountId: string;
  /** The account the token opened. The client MUST surface this to the user
   *  before asking for the encryption passphrase — a sign-in token can be
   *  delivered by a third party (deep link, paste), and the identity is the
   *  only thing that distinguishes "my account" from an attacker's. */
  email: string;
  /** null until the first device publishes key material. */
  keys: SyncKeyMaterial | null;
};

// ── /v1/account ──────────────────────────────────────────────────────────────

/**
 * Account tiers: `free` / `sync` / `pro` / `max` are the public ladder
 * (`sync` = the data plan: pro-sized storage, no bundled AI — built for BYOK
 * users), `staff` is internal-only. The tier decides quotas and nothing else
 * — the relay stores ciphertext either way. Tier → quota mapping lives
 * server-side (apps/relay/src/ports.ts); the wire carries the resolved
 * numbers in `AccountResponse.limits` so the client never hardcodes them.
 */
export type SyncTier = "free" | "sync" | "pro" | "max" | "staff";

/** Resolved quota numbers for the account's current tier; null = unlimited. */
export type SyncTierLimits = {
  /** Per single blob upload. */
  maxBlobBytes: number | null;
  /** Per account, total blob bytes. */
  maxAccountBlobBytes: number | null;
  /** Per account, total events in the mailbox. */
  maxAccountEvents: number | null;
  /** Bundled-AI budget per month; 0 = BYOK only (free tier), null = unmetered. */
  aiMonthlyCredits: number | null;
};

export type AccountResponse = {
  accountId: string;
  email: string;
  keys: SyncKeyMaterial | null;
  blobBytesUsed: number;
  /** Already resolved: an expired paid tier reads as "free" here. */
  tier: SyncTier;
  /** When the paid tier lapses (ms epoch); null = never / not applicable. */
  tierExpiresAtMs: number | null;
  eventsUsed: number;
  /** Bundled-AI credits consumed this UTC month (1 credit = $0.001). */
  aiCreditsUsed: number;
  /** True once a Stripe customer is linked — the portal button's gate. */
  hasBilling: boolean;
  limits: SyncTierLimits;
};

// ── /v1/billing ──────────────────────────────────────────────────────────────

export type BillingPlanId = "sync" | "pro" | "max";
/** POST /v1/billing/checkout — bearer optional (signed-out = web checkout). */
export type BillingCheckoutBody = { plan: BillingPlanId; locale?: string };
/** Both checkout and portal answer with a hosted-page URL to open. */
export type BillingSessionResponse = { url: string };

// ── /v1/ai ───────────────────────────────────────────────────────────────────

/**
 * The bundled-AI proxy surface. `POST /v1/ai/chat/completions` is
 * OpenAI-compatible passthrough (session bearer, model from this catalog);
 * this response describes what the deployment offers.
 */
export type AiModelsResponse = {
  /** First entry is the recommended default. */
  models: { id: string; name: string }[];
};

// ── /v1/events ───────────────────────────────────────────────────────────────

export type PushEventsBody = { events: SealedEventWire[] };
/** Event id → assigned server_seq. Re-pushing a known id returns its old seq. */
export type PushEventsResponse = { seqs: Record<string, number> };

export type PullEventsResponse = {
  events: SealedEventWire[];
  /**
   * Pull cursor for the next request (`?after=<next>`). When `events` comes
   * back shorter than the requested limit, the feed is drained.
   */
  next: number;
  /**
   * `events[i]`'s server_seq, parallel to `events`. A pulled envelope proves
   * the mailbox holds that id, so the client settles its push bookkeeping
   * from the pull itself; the array is optional only for older relays.
   */
  seqs?: number[];
};

/**
 * POST /v1/events/have — "which of these ids do you hold?" The exact answer
 * to an `unverified` bookkeeping row: a re-login, an account switch, or a
 * bookkeeping migration no longer re-uploads the library to find out.
 */
export type HaveEventsBody = { ids: string[] };
/** Only the KNOWN ids appear; an absent id owes a push. */
export type HaveEventsResponse = { seqs: Record<string, number> };

// ── /v1/blobs (HEAD) ─────────────────────────────────────────────────────────

/**
 * `HEAD /v1/blobs/<key>` answers 404 or 200 with these headers: the total
 * sealed bytes the relay holds for the key (v1: the whole object; v2: the
 * sum of every staged part) and the part count (0 for a v1 whole blob). The
 * client compares against what ITS bytes would seal to, so a HEAD settles
 * "already uploaded?" without moving the blob.
 */
export const BLOB_HEAD_BYTES_HEADER = "x-ra-blob-bytes";
export const BLOB_HEAD_PARTS_HEADER = "x-ra-blob-parts";

// ── Resumable chunked uploads ────────────────────────────────────────────────

/**
 * One upload of a chunked blob is named by an opaque id the client derives
 * from the blob key, the part layout and the plaintext's digest under the
 * account key (sync-envelope `blobUploadId`): the same content uploaded again
 * gets the same id, different content a different one, and the relay learns
 * nothing about the content from it.
 *
 *  - `PUT /v1/blobs/<key>?part=<i>&parts=<n>&upload=<id>` stages a part
 *    tagged with the id.
 *  - `HEAD /v1/blobs/<key>?upload=<id>&parts=<n>` answers 200 with
 *    BLOB_HEAD_STAGED_HEADER: how many parts, counting from part 0 and
 *    stopping at the first that is absent or carries another id, the relay
 *    holds for that upload. The client resumes at that part.
 *  - `PUT /v1/blobs/<key>?commit=1&parts=<n>&upload=<id>` refuses
 *    (`relay/blob-parts-missing`) unless every part carries the id, so two
 *    uploads of different content never publish as one blob.
 *
 * A relay that predates this ignores `upload`: its HEAD answers 404 or omits
 * the header, and the client starts from part 0 as before.
 */
export const BLOB_HEAD_STAGED_HEADER = "x-ra-blob-staged";
/** The shape the relay accepts for an upload id (the client sends 32 hex digits). */
export const BLOB_UPLOAD_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

// ── DELETE /v1/blobs, /v1/blob-deletions ─────────────────────────────────────

/**
 * `DELETE /v1/blobs/<key>?frontier=<seq>` deletes only while the mailbox holds
 * no event past `seq` (409 otherwise): the client decided the key is
 * unreferenced from a projection that has seen every event up to its pull
 * cursor, and an event appended since may name the key again. Without
 * `frontier` the delete is unconditional (superseded snapshot uploads).
 *
 * Every delete of a key the relay held enters the account's deletion feed,
 * one row per key, renumbered when the key is deleted again and announced
 * only once the bytes are gone. `GET /v1/blob-deletions?after=<seq>&limit=<n>`
 * pages it in delete order, so a device that still names a deleted key (a
 * concurrent re-import) can verify it and upload it again.
 */
export type BlobDeletionsResponse = {
  keys: string[];
  /** Feed cursor for the next request; drained when `keys` is short. */
  next: number;
  /**
   * The feed is capped per account: deletions at or below this seq were
   * dropped. A reader whose cursor is below it missed some, and re-verifies
   * every blob it believes the relay holds.
   */
  prunedThrough: number;
};

// ── /v1/snapshots ────────────────────────────────────────────────────────────

/**
 * A published projection checkpoint (docs/architecture/sync-engine.md): a `snapshot:`
 * blob the account's devices cut from a mailbox-exact log, plus the numbers a
 * bootstrapping device needs to trust it. One per (account, schemaVersion);
 * the relay understands none of the file — it stores ciphertext and
 * integers.
 */
export type SnapshotMeta = {
  blobKey: string;
  /** Every mailbox event with server_seq <= frontierSeq is reflected. */
  frontierSeq: number;
  /** The client schema the tables inside were cut under; must match exactly. */
  schemaVersion: number;
  /** Plaintext file size (the sealed blob is a little larger). */
  byteSize: number;
  /** Which device cut it (diagnostics only). */
  deviceId: string;
  createdAt: string;
};
export type PublishSnapshotBody = Omit<SnapshotMeta, "createdAt">;
export type SnapshotResponse = { snapshot: SnapshotMeta | null };

/**
 * Stable machine codes on relay error bodies. Additive only — clients branch
 * on them, so a code is never renamed or repurposed. The generic codes follow
 * the HTTP status; the specific ones separate causes that share a status
 * (every 413 says WHICH limit refused it: a per-file cap is final for that
 * file, an account quota clears once room is made).
 */
export const RELAY_ERROR_CODES = [
  "relay/bad-request",
  "relay/unauthorized",
  "relay/payment-required",
  "relay/forbidden",
  "relay/not-found",
  "relay/method-not-allowed",
  "relay/conflict",
  "relay/rate-limited",
  "relay/internal",
  "relay/not-configured",
  "relay/upstream-failed",
  "relay/keys-already-set",
  "relay/blob-too-large",
  "relay/blob-part-too-large",
  "relay/blob-quota-exceeded",
  "relay/event-too-large",
  "relay/batch-too-large",
  "relay/event-quota-exceeded",
  "relay/report-too-large",
  "relay/ai-request-too-large",
  // A chunked commit found a staged part missing (an interrupted or swept
  // upload): the upload starts again; nothing is wrong with the file.
  "relay/blob-parts-missing",
  // Too many deletions were begun and not finished: the bytes stay and the
  // delete is retried later.
  "relay/blob-deletion-backlog",
] as const;
export type RelayErrorCode = (typeof RELAY_ERROR_CODES)[number];

export const isRelayErrorCode = (value: unknown): value is RelayErrorCode =>
  typeof value === "string" && (RELAY_ERROR_CODES as readonly string[]).includes(value);

/**
 * Uniform error body for every non-2xx response. `code` is the contract;
 * `error` is human-readable wording for logs. Relays predating codes send
 * `error` only, and clients predating codes matched on its wording, so an
 * existing message keeps its text.
 */
export type RelayErrorResponse = { error: string; code?: RelayErrorCode };
