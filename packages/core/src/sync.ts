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

/** `device` names the device the new session belongs to (the account's
 *  device list); relays that predate device lists ignore it. */
export type AuthVerifyBody = { token: string; device?: DeviceLabel };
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

/**
 * POST /v1/auth/apple — Sign in with Apple through the system sheet on an
 * Apple device. The relay verifies the identity token, trades the code for
 * the grant it must revoke when the account is deleted, and answers a one-time
 * sign-in token for POST /v1/auth/verify, as every other door does. Devices
 * without the sheet use the web flow (/v1/auth/oauth/apple/start).
 */
export type AppleSignInBody = {
  identityToken: string;
  authorizationCode: string;
  /** The value whose SHA-256 (hex) the app asked Apple to put in the token. */
  nonce: string;
};
export type AppleSignInResponse = { token: string };

// ── /v1/devices ──────────────────────────────────────────────────────────────

/**
 * Every session the relay holds is one signed-in device. A device names
 * itself when it signs in (`AuthVerifyBody.device`) and may rename itself
 * later (`PUT /v1/devices/current`); any device of the account can list the
 * others (`GET /v1/devices`) and sign one out (`DELETE /v1/devices/:id`),
 * which ends that session, its doorbell socket included.
 */
export const DEVICE_PLATFORMS = ["macos", "windows", "linux", "ios", "android", "web"] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

export const isDevicePlatform = (value: unknown): value is DevicePlatform =>
  typeof value === "string" && (DEVICE_PLATFORMS as readonly string[]).includes(value);

/** User-perceived characters a device name keeps (`normalizeDeviceName`). */
export const DEVICE_NAME_MAX_LENGTH = 64;

// Control and invisible formatting code points would let a name look blank or
// reorder the text around it in another device's list.
const DEVICE_NAME_HIDDEN = /(?![\p{Join_Control}\p{Variation_Selector}])[\p{Cc}\p{Default_Ignorable_Code_Point}]/gu;
// Joiners and variation selectors shape the characters around them: a family
// emoji, a red heart, a Persian compound. They stay where they do, after a
// visible character (and, for a joiner, before one), and are hidden elsewhere.
const DEVICE_NAME_SHAPING =
  /([^\s\p{Join_Control}\p{Variation_Selector}])?([\p{Join_Control}\p{Variation_Selector}]+)(?=(\S)?)/gu;
function keepShaping(_: string, before: string | undefined, run: string, after: string | undefined): string {
  if (before === undefined) return "";
  const variation = /\p{Variation_Selector}/u.exec(run)?.[0] ?? "";
  const joiner = after === undefined ? "" : (/\p{Join_Control}/u.exec(run)?.[0] ?? "");
  return before + variation + joiner;
}

// Intl.Segmenter is in every runtime the protocol runs in (Workers, the
// webviews, Bun) but not in this package's TypeScript lib — the same
// structural typing book-layout.ts uses.
type GraphemeSegmenter = { segment(text: string): Iterable<{ segment: string }> };
let graphemes: GraphemeSegmenter | null = null;
function graphemeSegmenter(): GraphemeSegmenter {
  graphemes ??= new (
    Intl as unknown as {
      Segmenter: new (locale?: string, options?: { granularity: "grapheme" }) => GraphemeSegmenter;
    }
  ).Segmenter(undefined, { granularity: "grapheme" });
  return graphemes;
}

/**
 * A device name as the relay stores and every device shows it: hidden code
 * points removed, whitespace collapsed, at most DEVICE_NAME_MAX_LENGTH
 * characters. null when nothing visible is left — the list then names the device
 * by its platform.
 */
export function normalizeDeviceName(raw: string): string | null {
  // Line breaks and tabs are spacing, not hidden: they become spaces first.
  const visible = raw
    .replace(/\s+/gu, " ")
    .replace(DEVICE_NAME_HIDDEN, "")
    .replace(DEVICE_NAME_SHAPING, keepShaping)
    .replace(/ +/g, " ")
    .trim();
  if (!visible) return null;
  // Clamped by user-perceived characters, so an emoji or a letter with its
  // accents is never cut in half.
  const graphemes = Array.from(graphemeSegmenter().segment(visible), ({ segment }) => segment);
  if (graphemes.length <= DEVICE_NAME_MAX_LENGTH) return visible;
  return graphemes.slice(0, DEVICE_NAME_MAX_LENGTH).join("").trim();
}

/** How a device names itself. `name` null: it has no name it can tell. */
export type DeviceLabel = { name: string | null; platform: DevicePlatform };

/** PUT /v1/devices/current. */
export type LabelDeviceBody = DeviceLabel;

export type AccountDevice = {
  /** Public id of the session — what DELETE /v1/devices/:id takes. Never the credential. */
  id: string;
  /** null: the device never named itself (signed in before device names existed). */
  name: string | null;
  platform: DevicePlatform | null;
  /** ISO timestamps. */
  createdAt: string;
  /** When the device last reached the relay, to within DEVICE_LAST_SEEN_RESOLUTION_MS. */
  lastSeenAt: string;
  /** The device that asked. */
  current: boolean;
};

/** How stale `AccountDevice.lastSeenAt` may be: the relay records a device's
 *  requests at most this often, so tracking costs no write per request. */
export const DEVICE_LAST_SEEN_RESOLUTION_MS = 15 * 60_000;

export type DevicesResponse = { devices: AccountDevice[] };
export type DeviceResponse = { device: AccountDevice };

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
  /** Per account, total bytes of FILES: book files, covers and fonts — every
   *  blob that is not reading data (`syncBlobLedger`). The plan's storage. */
  maxAccountBlobBytes: number | null;
  /** Per account, total bytes of READING DATA stored as blobs: bodies of
   *  events too large for one record and published projection checkpoints
   *  (`syncBlobLedger` "records"). A fair-use bound far above any reading
   *  life, never the plan's selling point: reading data syncs on every plan. */
  maxAccountRecordBytes: number | null;
  /** Per account, total events in the mailbox. */
  maxAccountEvents: number | null;
  /** Bundled-AI budget per month; 0 = BYOK only (free tier), null = unmetered. */
  aiMonthlyCredits: number | null;
};

export type AccountResponse = {
  accountId: string;
  email: string;
  keys: SyncKeyMaterial | null;
  /** Bytes counted against `limits.maxAccountBlobBytes` (files). */
  blobBytesUsed: number;
  /** Bytes counted against `limits.maxAccountRecordBytes` (reading data).
   *  Relays that predate the split omit it and count both in `blobBytesUsed`. */
  recordBytesUsed: number;
  /** Already resolved: an expired paid tier reads as "free" here. */
  tier: SyncTier;
  /** When the paid tier lapses (ms epoch); null = never / not applicable. */
  tierExpiresAtMs: number | null;
  eventsUsed: number;
  /** Bundled-AI credits consumed this UTC month (1 credit = $0.001). */
  aiCreditsUsed: number;
  /** True once a Stripe customer is linked and Stripe is not outranked by an
   *  App Store subscription — the portal button's gate. */
  hasBilling: boolean;
  /** Who grants the current plan; null on the free plan. Relays that predate
   *  App Store subscriptions omit it. */
  planSource?: SyncPlanSource | null;
  limits: SyncTierLimits;
};

/**
 * Where a paid plan comes from, which decides where it can be changed:
 * Stripe's portal, the App Store's subscription settings, or nowhere (the
 * operator granted it).
 */
export type SyncPlanSource = "stripe" | "app-store" | "granted";

// ── /v1/billing ──────────────────────────────────────────────────────────────

export type BillingPlanId = "sync" | "pro" | "max";
/**
 * POST /v1/billing/checkout — bearer optional (signed-out = web checkout).
 * `ticket` (from POST /v1/billing/ticket) binds the checkout to that account
 * and returns the buyer to the app; `locale` is the landing's path prefix.
 */
export type BillingCheckoutBody = { plan: BillingPlanId; locale?: string; ticket?: string };
/** Both checkout and portal answer with a hosted-page URL to open. */
export type BillingSessionResponse = { url: string };

/**
 * POST /v1/billing/app-store — bearer. Hand the relay a transaction StoreKit
 * verified, as the App Store signed it (JWS). The relay checks the signature
 * itself and grants the plan to this account, unless the subscription already
 * belongs to another one (409 `relay/subscription-claimed`). Safe to repeat.
 */
export type AppStoreClaimBody = { signedTransaction: string };
/** The account's plan after the claim; an ended subscription grants nothing. */
export type AppStoreClaimResponse = { tier: SyncTier; tierExpiresAtMs: number | null };

// ── /v1/plugin-reports ───────────────────────────────────────────────────────

/** Why a reader reports a marketplace plugin (Settings → Plugins → Report). */
export const PLUGIN_REPORT_REASONS = ["harmful", "offensive", "privacy", "misleading", "broken", "other"] as const;
export type PluginReportReason = (typeof PLUGIN_REPORT_REASONS)[number];
/** Characters of `details` the relay accepts. */
export const PLUGIN_REPORT_DETAILS_MAX = 4_000;
/** POST /v1/plugin-reports — unauthenticated, throttled per address. */
export type PluginReportBody = {
  pluginId: string;
  pluginVersion: string;
  reason: PluginReportReason;
  details: string;
  /** An address to answer to, if the reader left one. */
  contact: string | null;
  appVersion: string;
  platform: string;
};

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

// ── Chunked uploads, one version per upload ──────────────────────────────────

/**
 * One upload of a chunked blob is named by an opaque id the client derives
 * from the blob key, the part layout and the plaintext's digest under the
 * account key (sync-envelope `blobUploadId`): the same content uploaded again
 * gets the same id, different content a different one, and the relay learns
 * nothing about the content from it. The id names a VERSION of the blob: its
 * parts are stored apart from every other version's, so staging new content
 * never touches the parts a committed version is read from.
 *
 *  - `PUT /v1/blobs/<key>?part=<i>&parts=<n>&upload=<id>` stages part `i` of
 *    that upload.
 *  - `HEAD /v1/blobs/<key>?upload=<id>&parts=<n>` answers 200 with
 *    BLOB_HEAD_STAGED_HEADER: how many of the upload's parts, counting from
 *    part 0, the relay holds. An interrupted upload resumes at that part.
 *  - `PUT /v1/blobs/<key>?commit=1&parts=<n>&upload=<id>` checks that every
 *    part of that upload is there, then replaces the main object with a
 *    descriptor naming the upload in one write, and only then sweeps the
 *    parts of every other version of the key.
 *  - `GET /v1/blobs/<key>` of a chunked blob carries BLOB_UPLOAD_HEADER: the
 *    upload whose parts the descriptor names, or BLOB_UNTAGGED_UPLOAD for one
 *    committed without an id. `GET ...?part=<i>&upload=<that value>` reads
 *    that version's part, or 404 once a newer commit swept it; a download
 *    pinned this way gets one whole version or fails, never a mix.
 *
 * Without `upload` (older clients), parts are staged in place at the
 * layout's original slots, commits and whole-blob PUTs work as they always
 * did, and `?part=<i>` reads the version the descriptor names at that moment.
 * A relay that predates this ignores `upload`: its staging HEAD answers 404
 * or omits the header, its GET omits BLOB_UPLOAD_HEADER, and the client
 * starts uploads from part 0 and reads parts unpinned, as before.
 */
export const BLOB_HEAD_STAGED_HEADER = "x-ra-blob-staged";
export const BLOB_UPLOAD_HEADER = "x-ra-blob-upload";
/** BLOB_UPLOAD_HEADER of a chunked blob committed without an upload id. */
export const BLOB_UNTAGGED_UPLOAD = "untagged";
/** The shape the relay accepts for an upload id (the client sends 32 hex digits). */
export const BLOB_UPLOAD_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

// ── Which ledger a blob counts against ───────────────────────────────────────

/**
 * Blob key prefixes that hold READING DATA rather than files: the body of an
 * event too large for one mailbox record (sync-envelope v2 references) and a
 * published projection checkpoint. Both are the reading record itself —
 * progress, highlights, notes, memory, conversations — in another shape, so
 * they count against `maxAccountRecordBytes`, never against the plan's file
 * storage. A chunked blob's parts (`<key>#…`) share their key's prefix.
 */
export const SYNC_RECORD_BLOB_PREFIXES = ["eventbody:", "snapshot:"] as const;

export type SyncBlobLedger = "files" | "records";

/** The quota a blob key counts against. Anything not known to be reading
 *  data — book files, covers, fonts, a prefix a newer client invents — is a
 *  file, so an unknown key can never slip past the plan's storage cap. */
export function syncBlobLedger(key: string): SyncBlobLedger {
  return SYNC_RECORD_BLOB_PREFIXES.some((prefix) => key.startsWith(prefix)) ? "records" : "files";
}

/** An event body's key: `eventbody:` + the lowercase hex SHA-256 of its event
 *  id (sync-envelope `eventBodyBlobKey`). The relay refuses any other shape
 *  under the prefix, so the reading-data ledger holds no free-form names. */
export const SYNC_EVENT_BODY_KEY_PATTERN = /^eventbody:[0-9a-f]{64}$/;

/**
 * The largest event body — the event's JSON, before sealing — a client sends.
 * The domain writes nothing near it: bulk data never travels as one event
 * (files are blobs, a backup restore is 16 KiB facts), and the largest single
 * events — an assistant turn with its tool results, a long note — are bounded
 * by what a model's context holds, a few MiB of text. A body past this stays
 * in the sender's outbox instead of reaching the relay, which refuses it as
 * too large (relay/blob-too-large).
 */
export const SYNC_MAX_EVENT_BODY_BYTES = 16 * 1024 * 1024;

/** What sealing may add on top of a body: 41 bytes per sealed part, so 64 KiB
 *  covers any part layout. The relay admits sealed bodies up to
 *  SYNC_MAX_EVENT_BODY_BYTES plus this. */
export const SYNC_EVENT_BODY_SEAL_ALLOWANCE = 64 * 1024;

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
  // Another device was committing the same blob for longer than this request
  // waited: the commit is retried later.
  "relay/blob-busy",
  // The account's reading-data ledger (`maxAccountRecordBytes`) is full: a
  // fair-use bound, distinct from the file storage `blob-quota-exceeded` names.
  "relay/record-quota-exceeded",
  // The App Store subscription already belongs to another ReadAware account.
  "relay/subscription-claimed",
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
