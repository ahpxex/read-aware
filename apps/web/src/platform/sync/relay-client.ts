/**
 * Typed HTTP client for the relay (protocol types from @read-aware/core).
 * A thin fetch wrapper: no retries, no state beyond the injected session
 * provider — pacing and failure policy belong to the engine and scheduler.
 * What it does own is a deadline on every exchange (see RelayTimeouts): a
 * request must end, so a cycle — and a backup waiting behind it — can.
 */
import {
  AppError,
  BLOB_HEAD_BYTES_HEADER,
  BLOB_HEAD_PARTS_HEADER,
  BLOB_HEAD_STAGED_HEADER,
  BLOB_UPLOAD_HEADER,
  ERR_APP_STORE_CLAIMED,
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_NETWORK,
  ERR_SYNC_QUOTA,
  ERR_SYNC_RECORD_QUOTA,
  isRelayErrorCode,
  type AccountDevice,
  type AccountResponse,
  type AppleSignInBody,
  type AppleSignInResponse,
  type AppStoreClaimBody,
  type AuthRequestResponse,
  type AuthVerifyResponse,
  type BillingCheckoutBody,
  type BillingPlanId,
  type BillingSessionResponse,
  type BlobDeletionsResponse,
  type DeviceLabel,
  type DeviceResponse,
  type DevicesResponse,
  type HaveEventsResponse,
  type PluginReportBody,
  type PublishSnapshotBody,
  type PullEventsResponse,
  type PushEventsResponse,
  type RelayErrorCode,
  type RelayErrorResponse,
  type SealedEventWire,
  type SnapshotMeta,
  type SnapshotResponse,
  type SyncKeyMaterial,
} from "@read-aware/core";

/**
 * The app's stable code for a relay refusal whose cause decides what the user
 * can do: out of room (clears once space is freed or the plan grows) versus a
 * file past the per-file cap (final for that file). Other relay codes carry
 * no app-level meaning beyond their HTTP status.
 */
function appCodeFor(relayCode: RelayErrorCode | undefined): string | undefined {
  switch (relayCode) {
    case "relay/blob-quota-exceeded":
    case "relay/event-quota-exceeded":
      return ERR_SYNC_QUOTA;
    case "relay/record-quota-exceeded":
      return ERR_SYNC_RECORD_QUOTA;
    case "relay/blob-too-large":
    case "relay/blob-part-too-large":
      return ERR_SYNC_FILE_TOO_LARGE;
    case "relay/subscription-claimed":
      return ERR_APP_STORE_CLAIMED;
    default:
      return undefined;
  }
}

export class RelayError extends Error {
  /** The relay's own wire code; absent from relays that predate codes. */
  readonly relayCode: RelayErrorCode | undefined;
  /** The app error code (`errorCode()`), when the relay's code maps to one. */
  readonly code: string | undefined;
  /** How long the relay asked us to hold off (its `Retry-After`), if it said. */
  readonly retryAfterMs: number | null;

  constructor(
    public status: number,
    message: string,
    relayCode?: RelayErrorCode,
    retryAfterMs: number | null = null,
  ) {
    super(`relay ${status}: ${message}`);
    this.name = "RelayError";
    this.relayCode = relayCode;
    this.code = appCodeFor(relayCode);
    this.retryAfterMs = retryAfterMs;
  }
}

/** `Retry-After` in its delay-seconds form (the only form the relay sends). */
function retryAfterMs(headers: Headers): number | null {
  const raw = headers.get("retry-after");
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  return Number(raw.trim()) * 1000;
}

/**
 * The relay's own address answered 200 but with the wrong kind of content — an
 * HTML page where ciphertext or JSON was expected. That is never the relay
 * talking: another service answers on its address (a relay URL pointing at the
 * wrong host, or a proxy that answers in its place). Asking again on the same
 * network gets the same answer, so callers say "another service" rather than
 * "unreachable", and never surface a misleading decode failure. A network
 * sign-in page that redirected the request elsewhere is not this: that is
 * `RelayInterceptedError`, which passes once the network lets the request through.
 */
export class RelayMisdirectedError extends Error {
  constructor(contentType: string) {
    super(
      `relay answered "${contentType || "unknown content"}" where ${""}sync data was expected — the relay URL likely points at the wrong server`,
    );
    this.name = "RelayMisdirectedError";
  }
}

/**
 * The request was redirected away from the relay's origin before anything
 * answered it: a network that intercepts traffic until its sign-in page is
 * completed (a captive portal). The relay itself never redirects an API
 * request. It is a network failure like any other — retryable, carrying the
 * network code — since the same request goes through once the network lets it.
 */
export class RelayInterceptedError extends AppError {
  constructor(method: string, path: string, origin: string) {
    super(ERR_SYNC_NETWORK, `relay ${method} ${path.split("?")[0]} was redirected to ${origin} by the network`, {
      retryable: true,
    });
    this.name = "RelayInterceptedError";
  }
}

/** The origin a response was redirected to, when that is not the relay's own. */
function interceptingOrigin(res: Response, base: string): string | null {
  if (!res.redirected || !res.url) return null;
  try {
    const reached = new URL(res.url).origin;
    return reached === new URL(base).origin ? null : reached;
  } catch {
    // An unparseable final URL is not the relay's either.
    return res.url;
  }
}

/**
 * The relay did not finish an exchange in time. Nothing distinguishes this
 * from a dropped connection for the caller — the usual cause is a socket that
 * died while the machine slept or the phone changed networks — so it carries
 * the network code and is retryable: the next cycle simply asks again.
 */
export class RelayTimeoutError extends AppError {
  constructor(method: string, path: string, phase: "response" | "body", ms: number) {
    // The query (cursors, part indexes) is noise in a log line; the route is not.
    super(ERR_SYNC_NETWORK, `relay ${method} ${path.split("?")[0]} timed out waiting for the ${phase} (${ms} ms)`, {
      retryable: true,
    });
    this.name = "RelayTimeoutError";
  }
}

/**
 * Deadlines bound DEAD exchanges, not slow ones. fetch() has no timeout of its
 * own, and a connection that died during sleep can leave a request pending
 * for as long as the OS keeps the socket — every later sync tick then finds
 * the cycle still running, and a backup waits behind it forever.
 *
 * - `responseMs`: how long the relay may take to start answering a request
 *   without a body. Every relay route answers from small, indexed lookups.
 * - `minUploadBytesPerSecond`: an upload's response cannot start before its
 *   body is sent, and fetch() reports no upload progress, so a request body
 *   extends the response deadline by its size at this rate. The default
 *   (256 kbit/s) lets a full 8 MiB blob part through a poor mobile link in
 *   under five minutes; a slower link fails the part, which stays queued
 *   for the next cycle.
 * - `stallMs`: how long a response body may go without delivering bytes. A
 *   download that keeps arriving is never cut off, however long it takes.
 */
export type RelayTimeouts = {
  responseMs: number;
  stallMs: number;
  minUploadBytesPerSecond: number;
};

export const DEFAULT_RELAY_TIMEOUTS: RelayTimeouts = {
  responseMs: 30_000,
  stallMs: 30_000,
  minUploadBytesPerSecond: 32 * 1024,
};

export type RelayClientOptions = {
  baseUrl: string;
  /** Current session token; null while signed out. */
  session: () => string | null;
  fetchFn?: typeof fetch;
  /** Per-exchange deadlines; tests shorten them. */
  timeouts?: Partial<RelayTimeouts>;
};

/** A finished exchange: the whole body was read inside the deadline. */
type RelayReply = { status: number; statusText: string; headers: Headers; body: Uint8Array };

const parseJson = <T>(reply: RelayReply): T => JSON.parse(new TextDecoder().decode(reply.body)) as T;

/** The `upload` query parameter of a chunked upload's part or commit. */
const uploadParam = (upload: string | undefined): string =>
  upload === undefined ? "" : `&upload=${encodeURIComponent(upload)}`;

function requestBytes(body: BodyInit | undefined): number {
  if (typeof body === "string") return new TextEncoder().encode(body).byteLength;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  return 0;
}

export type RelayClient = ReturnType<typeof createRelayClient>;

export function createRelayClient(options: RelayClientOptions) {
  const fetchFn = options.fetchFn ?? fetch;
  const base = options.baseUrl.replace(/\/$/, "");
  const timeouts: RelayTimeouts = { ...DEFAULT_RELAY_TIMEOUTS, ...options.timeouts };

  /**
   * One exchange, body included, under its deadline. The body is read here
   * rather than by the caller so no part of the exchange runs unbounded. On
   * expiry the fetch is aborted AND the wait abandoned: a fetch that ignores
   * its signal still cannot hold the caller.
   */
  async function exchange(
    method: string,
    path: string,
    body: BodyInit | undefined,
    headers: Record<string, string>,
  ): Promise<RelayReply> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expire!: (error: RelayTimeoutError) => void;
    const expired = new Promise<never>((_, reject) => {
      expire = reject;
    });
    // Observed through the races below; nobody is left to tell once the
    // exchange has settled.
    expired.catch(() => {});
    const arm = (phase: "response" | "body", ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const error = new RelayTimeoutError(method, path, phase, ms);
        controller.abort(error);
        expire(error);
      }, ms);
    };
    try {
      const uploadMs = Math.ceil((requestBytes(body) / timeouts.minUploadBytesPerSecond) * 1000);
      arm("response", timeouts.responseMs + uploadMs);
      const res = await Promise.race([
        fetchFn(`${base}${path}`, { method, body, headers, signal: controller.signal }),
        expired,
      ]);
      const intercepted = interceptingOrigin(res, base);
      if (intercepted) {
        // Nothing of the page is read: the body is dropped, and a failure to
        // drop it changes nothing for the error thrown here.
        res.body?.cancel().catch(() => {});
        throw new RelayInterceptedError(method, path, intercepted);
      }
      arm("body", timeouts.stallMs);
      const chunks: Uint8Array[] = [];
      let size = 0;
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await Promise.race([reader.read(), expired]);
          if (done) break;
          chunks.push(value);
          size += value.byteLength;
          arm("body", timeouts.stallMs);
        }
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { status: res.status, statusText: res.statusText, headers: res.headers, body: bytes };
    } catch (error) {
      // An abort we caused surfaces as our timeout, whatever shape the
      // runtime gave the rejection.
      if (controller.signal.reason instanceof RelayTimeoutError) throw controller.signal.reason;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function request(
    method: string,
    path: string,
    body?: BodyInit,
    contentType?: string,
    expect: "json" | "binary" | "none" = "json",
  ): Promise<RelayReply> {
    const headers: Record<string, string> = {};
    const session = options.session();
    if (session) headers.authorization = `Bearer ${session}`;
    if (contentType) headers["content-type"] = contentType;
    const res = await exchange(method, path, body, headers);
    if (res.status < 200 || res.status > 299) {
      let message = res.statusText;
      let relayCode: RelayErrorCode | undefined;
      try {
        const parsed = parseJson<Partial<Record<keyof RelayErrorResponse, unknown>>>(res);
        if (typeof parsed.error === "string" && parsed.error) message = parsed.error;
        // An unknown code (a newer relay) is left out rather than trusted.
        if (isRelayErrorCode(parsed.code)) relayCode = parsed.code;
      } catch {
        // non-JSON error body; keep the status text
      }
      throw new RelayError(res.status, message, relayCode, retryAfterMs(res.headers));
    }
    // A 200 with the wrong content kind is not the relay: it is some other
    // service answering on the relay's URL (a misconfigured base URL, a proxy
    // answering in its place). Catching it here turns "envelope failed to
    // decode" mysteries into a diagnosable "another service" upfront. A
    // sign-in page the network redirected to never gets this far (exchange).
    const kind = (res.headers.get("content-type") ?? "").toLowerCase();
    if (expect === "json" && res.status !== 204 && !kind.includes("application/json")) {
      throw new RelayMisdirectedError(kind);
    }
    if (expect === "binary" && !kind.includes("application/octet-stream")) {
      throw new RelayMisdirectedError(kind);
    }
    return res;
  }

  /**
   * A blob's main object, and for a chunked blob the version its descriptor
   * names (core BLOB_UPLOAD_HEADER) — read in one response, so part reads
   * pinned to it get that version or a 404, never another's parts. Null
   * version from a relay that names none. Null when the key is absent.
   */
  async function getBlobVersioned(key: string): Promise<{ bytes: Uint8Array; version: string | null } | null> {
    try {
      const res = await request("GET", `/v1/blobs/${encodeURIComponent(key)}`, undefined, undefined, "binary");
      return { bytes: res.body, version: res.headers.get(BLOB_UPLOAD_HEADER) };
    } catch (error) {
      if (error instanceof RelayError && error.status === 404) return null;
      throw error;
    }
  }

  const json = (method: string, path: string, body?: unknown) =>
    request(method, path, body === undefined ? undefined : JSON.stringify(body), "application/json");

  return {
    async requestMagicLink(email: string, lang?: string): Promise<AuthRequestResponse> {
      return parseJson<AuthRequestResponse>(await json("POST", "/v1/auth/request", { email, lang }));
    },
    /** `device` names the session it opens in the account's device list. */
    async verifyMagicLink(token: string, device?: DeviceLabel): Promise<AuthVerifyResponse> {
      return parseJson<AuthVerifyResponse>(await json("POST", "/v1/auth/verify", { token, device }));
    },
    /** Every device signed in to the account, this one marked `current`. */
    async listDevices(): Promise<AccountDevice[]> {
      return parseJson<DevicesResponse>(await json("GET", "/v1/devices")).devices;
    },
    /** Rename this device in the list (a session that signed in unnamed, or a renamed computer). */
    async labelCurrentDevice(label: DeviceLabel): Promise<AccountDevice> {
      return parseJson<DeviceResponse>(await json("PUT", "/v1/devices/current", label)).device;
    },
    /** Sign a device of this account out; its next request answers 401. */
    async signOutDevice(id: string): Promise<void> {
      await request("DELETE", `/v1/devices/${encodeURIComponent(id)}`);
    },
    async account(): Promise<AccountResponse> {
      return parseJson<AccountResponse>(await json("GET", "/v1/account"));
    },
    /**
     * Publish this account's key material. "conflict" = another device won the
     * race; the canonical material comes back so the caller re-verifies
     * against it.
     */
    async publishKeys(
      keys: SyncKeyMaterial,
    ): Promise<{ outcome: "set" } | { outcome: "conflict"; keys: SyncKeyMaterial | null }> {
      try {
        await json("POST", "/v1/account/keys", keys);
        return { outcome: "set" };
      } catch (error) {
        if (error instanceof RelayError && error.status === 409) {
          const account = await this.account();
          return { outcome: "conflict", keys: account.keys };
        }
        throw error;
      }
    },
    async logout(): Promise<void> {
      await json("POST", "/v1/auth/logout", {});
    },
    /** One-shot ticket for the doorbell socket — the session never rides in a URL. */
    async watchTicket(): Promise<string> {
      const res = await json("POST", "/v1/events/watch-ticket", {});
      return parseJson<{ ticket: string }>(res).ticket;
    },
    async deleteAccount(): Promise<void> {
      await request("DELETE", "/v1/account");
    },
    /**
     * Hosted Stripe checkout for a plan — the URL opens in the system browser.
     * With a billing ticket the relay binds the checkout to this account and
     * sends the buyer back into the app (readaware://billing/success) once it
     * is paid; without one it falls back to the session bearer, which returns
     * to the pricing page instead.
     */
    async createCheckout(plan: BillingPlanId, options: { locale?: string; ticket?: string } = {}): Promise<string> {
      const body: BillingCheckoutBody = { plan, ...options };
      const res = await json("POST", "/v1/billing/checkout", body);
      return parseJson<BillingSessionResponse>(res).url;
    },
    /**
     * Short-lived ticket that lets the pricing page start a checkout BOUND to
     * this account (and return the buyer to the app) — the session itself
     * never rides in a URL.
     */
    async billingTicket(): Promise<string> {
      const res = await json("POST", "/v1/billing/ticket", {});
      return parseJson<{ ticket: string }>(res).ticket;
    },
    /** Hosted subscription management; 404 until a purchase linked a customer. */
    async createPortal(): Promise<string> {
      const res = await json("POST", "/v1/billing/portal", {});
      return parseJson<BillingSessionResponse>(res).url;
    },
    /** Hand the relay a transaction the App Store signed: it becomes this account's plan. */
    async claimAppStoreSubscription(signedTransaction: string): Promise<void> {
      const body: AppStoreClaimBody = { signedTransaction };
      await json("POST", "/v1/billing/app-store", body);
    },
    /** The system's Sign in with Apple, for a one-time token `verifyMagicLink` takes. */
    async signInWithApple(body: AppleSignInBody): Promise<string> {
      return parseJson<AppleSignInResponse>(await json("POST", "/v1/auth/apple", body)).token;
    },
    /** Tell the marketplace's keepers about a plugin. Needs no account. */
    async reportPlugin(body: PluginReportBody): Promise<void> {
      await json("POST", "/v1/plugin-reports", body);
    },
    async pushEvents(events: SealedEventWire[]): Promise<Record<string, number>> {
      const res = await json("POST", "/v1/events", { events });
      return parseJson<PushEventsResponse>(res).seqs;
    },
    async pullEvents(after: number, limit: number): Promise<PullEventsResponse> {
      const res = await json("GET", `/v1/events?after=${after}&limit=${limit}`);
      return parseJson<PullEventsResponse>(res);
    },
    /** Which of `ids` the mailbox holds, with their seqs (absent = unknown). */
    async haveEvents(ids: string[]): Promise<Record<string, number>> {
      const res = await json("POST", "/v1/events/have", { ids });
      return parseJson<HaveEventsResponse>(res).seqs;
    },
    /** Sealed bytes + part count the relay holds for `key`; null when absent. */
    async headBlob(key: string): Promise<{ bytes: number; parts: number } | null> {
      try {
        const res = await request("HEAD", `/v1/blobs/${encodeURIComponent(key)}`, undefined, undefined, "none");
        return {
          bytes: Number(res.headers.get(BLOB_HEAD_BYTES_HEADER) ?? "0"),
          parts: Number(res.headers.get(BLOB_HEAD_PARTS_HEADER) ?? "0"),
        };
      } catch (error) {
        if (error instanceof RelayError && error.status === 404) return null;
        throw error;
      }
    },
    /**
     * How many of upload `upload`'s `parts` parts the relay holds, counting
     * from part 0 — where an interrupted upload resumes. Null when the relay
     * cannot tell: one that predates resumable uploads ignores `upload` and
     * answers an ordinary HEAD (404, or 200 without the staged header).
     */
    async stagedBlobParts(key: string, parts: number, upload: string): Promise<number | null> {
      let res: RelayReply;
      try {
        res = await request(
          "HEAD",
          `/v1/blobs/${encodeURIComponent(key)}?upload=${encodeURIComponent(upload)}&parts=${parts}`,
          undefined,
          undefined,
          "none",
        );
      } catch (error) {
        if (error instanceof RelayError && error.status === 404) return null;
        throw error;
      }
      const raw = res.headers.get(BLOB_HEAD_STAGED_HEADER);
      if (raw === null || !/^\d+$/.test(raw)) return null;
      return Math.min(Number(raw), parts);
    },
    /** The account's blob usage against its tier's cap (null = unmetered) —
     *  what decides whether a quota-refused upload is worth another try. */
    async blobQuota(): Promise<{ usedBytes: number; maxBytes: number | null }> {
      const account = await this.account();
      return { usedBytes: account.blobBytesUsed, maxBytes: account.limits.maxAccountBlobBytes };
    },
    async latestSnapshot(schemaVersion: number): Promise<SnapshotMeta | null> {
      const res = await json("GET", `/v1/snapshots?schema=${schemaVersion}`);
      return parseJson<SnapshotResponse>(res).snapshot;
    },
    /** "conflict" = a snapshot at least as fresh already exists; the caller
     *  deletes its redundant upload. */
    async publishSnapshot(meta: PublishSnapshotBody): Promise<"published" | "conflict"> {
      try {
        await json("PUT", "/v1/snapshots", meta);
        return "published";
      } catch (error) {
        if (error instanceof RelayError && error.status === 409) return "conflict";
        throw error;
      }
    },
    async putBlob(key: string, bytes: Uint8Array): Promise<void> {
      await request("PUT", `/v1/blobs/${encodeURIComponent(key)}`, bytes as unknown as BodyInit);
    },
    /** Stage one sealed part of a chunked blob (see sync-envelope.ts v2),
     *  tagged with its upload when there is one (`blobUploadId`). */
    async putBlobPart(key: string, index: number, parts: number, bytes: Uint8Array, upload?: string): Promise<void> {
      await request(
        "PUT",
        `/v1/blobs/${encodeURIComponent(key)}?part=${index}&parts=${parts}${uploadParam(upload)}`,
        bytes as unknown as BodyInit,
      );
    },
    /** Commit a chunked upload: all `parts` staged parts become the blob.
     *  With `upload`, the relay refuses unless every part is that upload's. */
    async commitBlob(key: string, parts: number, upload?: string): Promise<void> {
      await request("PUT", `/v1/blobs/${encodeURIComponent(key)}?commit=1&parts=${parts}${uploadParam(upload)}`);
    },
    async getBlob(key: string): Promise<Uint8Array | null> {
      return (await getBlobVersioned(key))?.bytes ?? null;
    },
    getBlobVersioned,
    /** Fetch one sealed part of a chunked blob — of `version` when given
     *  (what `getBlobVersioned` reported), else of the version committed now. */
    async getBlobPart(key: string, index: number, version?: string): Promise<Uint8Array> {
      const res = await request(
        "GET",
        `/v1/blobs/${encodeURIComponent(key)}?part=${index}${uploadParam(version)}`,
        undefined,
        undefined,
        "binary",
      );
      return res.body;
    },
    /** With `frontierSeq`, the relay refuses (409) while its mailbox holds
     *  events past that seq — events the caller's decision has not seen. */
    async deleteBlob(key: string, deleteOptions: { frontierSeq?: number } = {}): Promise<void> {
      const frontier = deleteOptions.frontierSeq === undefined ? "" : `?frontier=${deleteOptions.frontierSeq}`;
      await request("DELETE", `/v1/blobs/${encodeURIComponent(key)}${frontier}`);
    },
    /** The account's deletion feed after `after`, in delete order. */
    async blobDeletionsAfter(after: number, limit: number): Promise<BlobDeletionsResponse> {
      return parseJson<BlobDeletionsResponse>(await json("GET", `/v1/blob-deletions?after=${after}&limit=${limit}`));
    },
  };
}
