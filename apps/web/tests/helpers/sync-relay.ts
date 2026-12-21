/**
 * The ReadAware relay as an integration test reaches it: the relay's own
 * router (`apps/relay`, its real SQL over bun:sqlite — `apps/relay/test/harness.ts`)
 * answering the app's HTTP requests at the one boundary the app has with it,
 * `fetch`. The relay client, the sync engine and the scheduler above it run
 * as in the desktop app; what the relay says (an account's plan, its devices,
 * the mailbox, a 401 for a signed-out session, a full quota) is the relay's
 * own answer, not a test's guess at it.
 *
 * What the app cannot get from a router running in-process is stated by the
 * test instead:
 * - an outage (`fault`): the network gone, the server down or limiting,
 *   another service answering on the relay's address;
 * - a request held on its way (`hold`), so a test sees the app mid-cycle;
 * - the doorbell socket: a stand-in `WebSocket` that opens when the relay
 *   honors the ticket the app traded its session for, and rings when the
 *   test says another device wrote (`ring`).
 *
 * Other devices of the account are `peer`s: signed in on the same relay,
 * they publish key material, push sealed events and sign devices out through
 * the relay's HTTP API, as another ReadAware install would.
 */
import type { AccountDevice, RelayErrorCode, SyncKeyMaterial, SyncTier } from "@read-aware/core";
import { login, makeRelay } from "@read-aware/relay/test-harness";
import { createRelayClient, RelayTimeoutError, type RelayTimeouts } from "@/platform/sync/relay-client";
import { DEFAULT_RELAY_URL } from "@/platform/sync/relay-url";
import {
  deriveMasterKey,
  makeKeyCheck,
  sealBlob,
  sealBlobPart,
  sealEvent,
  toBase64,
  type KdfParams,
  type PlainEvent,
} from "@/platform/sync-envelope";

/** Cheap Argon2id for key material a peer publishes: joining derives with it. */
export const PEER_KDF: KdfParams = { algo: "argon2id", t: 1, m: 64, p: 1 };
const PEER_SALT = "cGVlci1zYWx0LXBlZXItc2FsdA==";

/** How a faulted request is answered. */
export type RelayFault =
  /** The network is gone: fetch rejects as a browser's does. */
  | "offline"
  /** Something else answers on the relay's address (a captive portal, a proxy). */
  | "html"
  /** The relay answers this status, with its wire code and `Retry-After` when given. */
  | { status: number; code?: string; error?: string; retryAfterSeconds?: number };

/** Which requests a fault or hold applies to: a method and a path prefix (`/v1/events`). */
export type RelayRoute = { method?: string; path: string | RegExp };

export type RelayRequest = { method: string; path: string; session: string | null };

export type Peer = {
  session: string;
  accountId: string;
  email: string;
  /** The account's master key, once this peer published or joined the key material. */
  masterKey: Uint8Array | null;
  /** Sets the account's passphrase, as the first device does. */
  publishKeys(passphrase: string): Promise<Uint8Array>;
  /** Seals and pushes events, as another device's sync cycle does. */
  push(events: PlainEvent[]): Promise<Record<string, number>>;
  /** The account's devices, as this peer's Account page reads them. */
  devices(): Promise<AccountDevice[]>;
  /** Signs a device of the account out, from this peer. */
  signOut(deviceId: string): Promise<void>;
  /**
   * Uploads a file (a book, a cover) as another device's cycle does: sealed
   * whole under the account's key, or under `sealedWith` (another account's
   * key, ciphertext this account cannot open).
   */
  putBlob(key: string, bytes: Uint8Array, sealedWith?: Uint8Array): Promise<void>;
  /** Uploads a file in sealed parts, one per `parts` entry, as a large book goes up. */
  putChunkedBlob(key: string, parts: Uint8Array[]): Promise<void>;
};

/** One doorbell socket the app opened. */
type DoorbellSocket = {
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  closed: boolean;
  /** The relay's id of the session the socket was opened for. */
  sessionId: string | null;
  close(): void;
};

export type TestRelay = {
  /** The relay's own test controls: its clock, request budget, stored rows. */
  readonly server: ReturnType<typeof makeRelay>;
  /** Every request the app made, in order. */
  readonly requests: readonly RelayRequest[];
  /** Requests the app made to `route` so far. */
  requestsTo(route: RelayRoute): RelayRequest[];
  /** A device of `email` signed in elsewhere (named `name` in the device list). */
  peer(email: string, name?: string): Promise<Peer>;
  /** Requests to `route` are answered by `fault` from now on, until the returned undo. */
  fault(route: RelayRoute, fault: RelayFault): () => void;
  /**
   * The next request to `route` waits until `release()`: `arrived` settles
   * when it is held. Cleanup releases what is still held.
   */
  hold(route: RelayRoute): { arrived: Promise<void>; release(): void };
  /**
   * Lets every held request go on and drops the holds still waiting for one.
   * A test's cleanup calls it before stopping the device, whose last cycle
   * may be waiting on a hold a failed assertion never released.
   */
  releaseHolds(): void;
  /** Another device wrote: every open doorbell rings. */
  ring(): void;
  /** The app's doorbell sockets that are open now. */
  readonly openDoorbells: number;
  restore(): void;
};

const RELAY = new URL(DEFAULT_RELAY_URL).origin;

function matches(route: RelayRoute, method: string, path: string): boolean {
  if (route.method && route.method !== method) return false;
  return typeof route.path === "string" ? path.startsWith(route.path) : route.path.test(path);
}

function faultResponse(fault: Exclude<RelayFault, "offline">): Response {
  if (fault === "html")
    return new Response("<!doctype html><title>Sign in to the network</title>", {
      status: 200,
      headers: { "content-type": "text/html" },
    });
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (fault.retryAfterSeconds !== undefined) headers["retry-after"] = String(fault.retryAfterSeconds);
  return new Response(JSON.stringify({ error: fault.error ?? `status ${fault.status}`, code: fault.code }), {
    status: fault.status,
    headers,
  });
}

/**
 * Installs the relay behind `fetch` (and the doorbell behind `WebSocket`)
 * until `restore()`. Any request to another origin fails the test: sync
 * talks to the relay and to nothing else.
 */
export function installRelay(config: Parameters<typeof makeRelay>[0] = {}): TestRelay {
  // Peers sign in through the same door as the app: a test's handful of
  // sign-ins must not trip the per-address limit meant for abuse.
  const server = makeRelay({ authMailPerEmailPer15Min: 100, ...config });
  const requests: RelayRequest[] = [];
  const faults: Array<{ route: RelayRoute; fault: RelayFault }> = [];
  type Hold = { route: RelayRoute; gate: PromiseWithResolvers<void>; arrived: PromiseWithResolvers<void> };
  const holds: Hold[] = [];
  /** Held requests that arrived and wait for their release. */
  const waiting: Hold[] = [];
  const strays: string[] = [];
  const sockets: DoorbellSocket[] = [];
  const handle = (request: Request) => server.handle(request);

  const savedFetch = globalThis.fetch;
  const savedSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    // The relay answers in-process; nothing is left to abort. The page's own
    // AbortSignal (jsdom's, where a test installs it) is not one bun's
    // Request takes, so the signal stays behind: the client's deadlines
    // still give up on a request that never answers.
    const request = new Request(input, init && { ...init, signal: undefined });
    const url = new URL(request.url);
    if (url.origin !== RELAY) {
      strays.push(`${request.method} ${request.url}`);
      throw new TypeError("Failed to fetch");
    }
    const path = `${url.pathname}${url.search}`;
    const session = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? null;
    requests.push({ method: request.method, path, session });
    const held = holds.findIndex((entry) => matches(entry.route, request.method, path));
    if (held >= 0) {
      const [entry] = holds.splice(held, 1);
      waiting.push(entry!);
      entry!.arrived.resolve();
      await entry!.gate.promise;
    }
    const fault = faults.findLast((entry) => matches(entry.route, request.method, path))?.fault;
    if (fault === "offline") throw new TypeError("Failed to fetch");
    if (fault) return faultResponse(fault);
    return handle(request);
  }) as typeof fetch;

  /**
   * The doorbell: the app trades its session for a ticket over HTTP (served
   * above), then opens a socket with it. The relay redeems the ticket; a
   * socket it refuses closes, one it accepts opens and rings on `ring()`.
   */
  class Doorbell implements DoorbellSocket {
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    sessionId: string | null = null;
    constructor(url: string) {
      sockets.push(this);
      const http = url.replace(/^ws/, "http");
      const opened = server.watchSessions.length;
      void handle(new Request(http)).then(
        (response) => {
          this.sessionId = server.watchSessions[opened] ?? null;
          if (this.closed) return;
          if (response.ok) this.onopen?.();
          else this.close();
        },
        () => this.close(),
      );
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      queueMicrotask(() => this.onclose?.());
    }
  }
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, writable: true, value: Doorbell });

  const relay: TestRelay = {
    server,
    requests,
    requestsTo: (route) => requests.filter((request) => matches(route, request.method, request.path)),
    async peer(email, name = "Reader's iPhone") {
      const signedIn = await login(handle, email, { name, platform: "ios" });
      const call = async (method: string, path: string, body?: unknown) => {
        const bytes = body instanceof Uint8Array;
        const response = await handle(
          new Request(`${RELAY}${path}`, {
            method,
            body: body === undefined ? undefined : bytes ? body : JSON.stringify(body),
            headers: {
              authorization: `Bearer ${signedIn.session}`,
              "content-type": bytes ? "application/octet-stream" : "application/json",
            },
          }),
        );
        if (!response.ok) throw new Error(`peer ${method} ${path}: ${response.status} ${await response.text()}`);
        return response.status === 204 ? null : ((await response.json()) as unknown);
      };
      const peer: Peer = {
        session: signedIn.session,
        accountId: signedIn.accountId,
        email: signedIn.email,
        masterKey: null,
        async publishKeys(passphrase) {
          const key = deriveMasterKey(passphrase, PEER_SALT, PEER_KDF);
          const keys: SyncKeyMaterial = { kdfSalt: PEER_SALT, kdfParams: PEER_KDF, keyCheck: makeKeyCheck(key) };
          await call("POST", "/v1/account/keys", keys);
          peer.masterKey = key;
          return key;
        },
        async push(events) {
          if (!peer.masterKey) throw new Error("the peer has no master key: publish the keys first");
          const key = peer.masterKey;
          const pushed = (await call("POST", "/v1/events", {
            events: events.map((event) => sealEvent(key, event)),
          })) as {
            seqs: Record<string, number>;
          };
          return pushed.seqs;
        },
        async devices() {
          return ((await call("GET", "/v1/devices")) as { devices: AccountDevice[] }).devices;
        },
        async putBlob(key, bytes, sealedWith) {
          const sealer = sealedWith ?? peer.masterKey;
          if (!sealer) throw new Error("the peer has no master key: publish the keys first");
          await call("PUT", `/v1/blobs/${encodeURIComponent(key)}`, sealBlob(sealer, key, bytes));
        },
        async putChunkedBlob(key, parts) {
          const sealer = peer.masterKey;
          if (!sealer) throw new Error("the peer has no master key: publish the keys first");
          const path = `/v1/blobs/${encodeURIComponent(key)}`;
          const upload = "peer-upload-0000000001";
          for (const [index, part] of parts.entries())
            await call(
              "PUT",
              `${path}?part=${index}&parts=${parts.length}&upload=${upload}`,
              sealBlobPart(sealer, key, index, parts.length, part),
            );
          await call("PUT", `${path}?commit=1&parts=${parts.length}&upload=${upload}`);
        },
        async signOut(deviceId) {
          await call("DELETE", `/v1/devices/${encodeURIComponent(deviceId)}`);
          // The relay closes the signed-out device's doorbell (the DO's job).
          for (const socket of sockets)
            if (socket.sessionId !== null && server.watchDrops.includes(socket.sessionId)) socket.close();
        },
      };
      return peer;
    },
    fault(route, fault) {
      const entry = { route, fault };
      faults.push(entry);
      return () => {
        const at = faults.indexOf(entry);
        if (at >= 0) faults.splice(at, 1);
      };
    },
    hold(route) {
      const entry = { route, gate: Promise.withResolvers<void>(), arrived: Promise.withResolvers<void>() };
      holds.push(entry);
      return { arrived: entry.arrived.promise, release: () => entry.gate.resolve() };
    },
    ring() {
      for (const socket of sockets)
        if (!socket.closed) socket.onmessage?.({ data: JSON.stringify({ type: "changed", seq: 0 }) });
    },
    get openDoorbells() {
      return sockets.filter((socket) => !socket.closed).length;
    },
    releaseHolds() {
      for (const entry of [...holds.splice(0), ...waiting.splice(0)]) entry.gate.resolve();
    },
    restore() {
      for (const entry of [...holds.splice(0), ...waiting.splice(0)]) entry.gate.resolve();
      faults.splice(0);
      for (const socket of sockets) socket.close();
      globalThis.fetch = savedFetch;
      if (savedSocket) Object.defineProperty(globalThis, "WebSocket", savedSocket);
      else Reflect.deleteProperty(globalThis, "WebSocket");
      if (strays.length > 0) throw new Error(`the app fetched beyond the relay: ${strays.join(", ")}`);
    },
  };
  return relay;
}

/** The base64 the app keeps a master key as (`sync.master-key`). */
export const masterKeyBase64 = toBase64;

// ── One device's relay client, for the engine suites ──────────────────────────

/**
 * The first-party relay, in process, for the web sync suites: its real router,
 * mailbox SQL and account store (apps/relay/test/harness.ts, the same harness
 * the relay's own suite runs on), behind a `fetch` the app's own relay client
 * (`platform/sync/relay-client.ts`) talks to. A suite that syncs through it
 * exercises the protocol as deployed — status codes, error codes, headers,
 * idempotency, versioned blob parts, quotas, the deletion feed — instead of a
 * stand-in written from the same assumptions as the engine.
 *
 * Between the client and the relay sits a `FaultyNetwork`: what a real
 * network and a real server do to an exchange that the relay's code cannot be
 * asked to do (a response lost after the server committed, a request that
 * never arrives, a deadline that passes, a truncated body, a 5xx burst, an
 * old response replayed). Faults are injected per route, so a test names
 * exactly which exchange goes wrong.
 *
 * Only R2 is a Map inside the harness; `relay.shelf` reaches it, for a test
 * that inspects what is stored or injects a storage fault (an object lost or
 * corrupted at rest).
 */

export const RELAY_URL = "https://relay.test";
/** The operator secret the in-process relay accepts on its admin routes. */
const ADMIN_TOKEN = "relay-suite-admin-token";

export type RelayHarness = ReturnType<typeof makeRelay>;
export type RelayHarnessConfig = Parameters<typeof makeRelay>[0];

/** `fetch` onto the relay's handler, as the Worker runtime would call it. */
export function relayFetch(harness: RelayHarness): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) =>
    harness.handle(new Request(input, init))) as typeof fetch;
}

/** A device signed in to `email`'s account (the magic-link round trip, echoed). */
export async function signIn(
  harness: RelayHarness,
  email: string,
  device?: { name: string | null; platform: string },
): Promise<{ session: string; accountId: string }> {
  const signed = await login(harness.handle, email, device);
  return { session: signed.session, accountId: signed.accountId };
}

// ── Faults between the client and the relay ──────────────────────────────────

export type NetworkFault =
  /** The request never reaches the relay; the client sees a dropped connection. */
  | { kind: "drop" }
  /** The relay handles the request (and commits it); the response is lost. */
  | { kind: "lose-response" }
  /** The relay handles it; the client's own deadline passes before any answer. */
  | { kind: "timeout" }
  /** A server or proxy answers instead of the relay (5xx, 429), uncommitted. */
  | { kind: "status"; status: number; code?: RelayErrorCode; retryAfterSeconds?: number }
  /** The relay handles it; the body arrives cut off halfway. */
  | { kind: "truncate" }
  /** The last response to the same URL is delivered again instead (a GET answered twice). */
  | { kind: "replay" };

export type Route = { method: string; path: string; url: URL };

/**
 * Holds each request until a test lets it through, and decides its fate then
 * (null: delivered as is). A model-based suite uses it to interleave several
 * devices' requests in an order it picks and to fail the ones it picks.
 */
export type NetworkGate = (route: Route, request: Request) => Promise<NetworkFault | null>;
type FaultRule = { matches: (route: Route) => boolean; fault: NetworkFault; remaining: number };

export type ExchangeRecord = {
  method: string;
  path: string;
  /** What happened: the relay's status, or the fault that intervened. */
  outcome: number | NetworkFault["kind"];
};

const ROUTE_ERROR_BODY = (status: number, code?: RelayErrorCode) =>
  JSON.stringify({ error: `injected ${status}`, ...(code ? { code } : {}) });

/** A copy of a response whose body can be read again (the original is consumed). */
async function snapshotResponse(response: Response): Promise<{ status: number; headers: Headers; body: Uint8Array }> {
  return {
    status: response.status,
    headers: new Headers(response.headers),
    body: new Uint8Array(await response.arrayBuffer()),
  };
}

const rebuild = (copy: { status: number; headers: Headers; body: Uint8Array }, body = copy.body) =>
  new Response(copy.status === 204 || copy.status === 304 ? null : body.slice(), {
    status: copy.status,
    headers: copy.headers,
  });

/**
 * The wire between one client and the relay. Without injected faults it is a
 * plain in-process call. `inject(match, fault, times)` makes the next `times`
 * exchanges whose method and path match go wrong in the given way; `log`
 * records every exchange and how it ended.
 */
export class FaultyNetwork {
  readonly log: ExchangeRecord[] = [];
  private readonly rules: FaultRule[] = [];
  private readonly lastResponses = new Map<string, { status: number; headers: Headers; body: Uint8Array }>();
  /** When set, every exchange waits on it first (see NetworkGate). */
  gate: NetworkGate | null = null;

  constructor(private readonly upstream: typeof fetch) {}

  /** `match` is "METHOD /path-prefix" ("POST /v1/events"), or a predicate. */
  inject(match: string | ((route: Route) => boolean), fault: NetworkFault, times = 1): this {
    const matches =
      typeof match === "function"
        ? match
        : (() => {
            const [method, prefix] = match.split(" ");
            return (route: Route) => route.method === method && route.path.startsWith(prefix);
          })();
    this.rules.push({ matches, fault, remaining: times });
    return this;
  }

  /** Drop every rule not yet spent. */
  heal(): void {
    this.rules.length = 0;
  }

  /** Exchanges whose method and path match, in order. */
  exchanges(match: string): ExchangeRecord[] {
    const [method, prefix] = match.split(" ");
    return this.log.filter((entry) => entry.method === method && entry.path.startsWith(prefix));
  }

  readonly fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const route: Route = { method: request.method, path: url.pathname, url };
    const gated = this.gate ? await this.gate(route, request.clone()) : null;
    const rule = this.rules.find((candidate) => candidate.remaining > 0 && candidate.matches(route));
    if (rule) rule.remaining -= 1;
    const fault = gated ?? rule?.fault;
    const record = (outcome: ExchangeRecord["outcome"]) =>
      this.log.push({ method: request.method, path: url.pathname + url.search, outcome });
    const urlKey = `${request.method} ${url.pathname}${url.search}`;

    if (fault?.kind === "drop") {
      record("drop");
      throw new TypeError("network connection lost before the request was sent");
    }
    if (fault?.kind === "status") {
      record("status");
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (fault.retryAfterSeconds !== undefined) headers["retry-after"] = String(fault.retryAfterSeconds);
      return new Response(ROUTE_ERROR_BODY(fault.status, fault.code), { status: fault.status, headers });
    }
    if (fault?.kind === "replay") {
      const previous = this.lastResponses.get(urlKey);
      if (previous) {
        record("replay");
        return rebuild(previous);
      }
    }

    const response = await this.upstream(request);
    const copy = await snapshotResponse(response);
    if (request.method === "GET" && copy.status >= 200 && copy.status < 300) this.lastResponses.set(urlKey, copy);

    if (fault?.kind === "lose-response") {
      record("lose-response");
      throw new TypeError("network connection lost before the response arrived");
    }
    if (fault?.kind === "timeout") {
      record("timeout");
      // What the relay client throws when its own deadline passes: the same
      // error, so the caller cannot tell the two apart (relay-client.ts).
      throw new RelayTimeoutError(request.method, url.pathname, "response", 30_000);
    }
    if (fault?.kind === "truncate") {
      record("truncate");
      return rebuild(copy, copy.body.slice(0, Math.floor(copy.body.length / 2)));
    }
    record(copy.status);
    return rebuild(copy);
  }) as typeof fetch;
}

// ── One account on an in-process relay, as the engine's relay port ───────────

export type RealRelayOptions = {
  config?: RelayHarnessConfig;
  /** Reuse a relay (another device of the same or another account). */
  harness?: RelayHarness;
  email?: string;
  timeouts?: Partial<RelayTimeouts>;
};

/**
 * A signed-in device's relay client against an in-process relay, with the
 * network between them and the account's state to inspect. It IS the
 * engine's relay port: the client the scheduler builds (`syncRelayClient`).
 */
export async function realRelay(options: RealRelayOptions = {}) {
  const harness = options.harness ?? makeRelay({ adminToken: ADMIN_TOKEN, ...options.config });
  const email = options.email ?? "reader@example.com";
  const signed = await signIn(harness, email);
  let session: string | null = signed.session;
  const network = new FaultyNetwork(relayFetch(harness));
  const client = createRelayClient({
    baseUrl: RELAY_URL,
    session: () => session,
    fetchFn: network.fetch,
    timeouts: options.timeouts,
  });
  return Object.assign(client, {
    harness,
    network,
    email,
    accountId: signed.accountId,
    /** Events the account's mailbox holds. */
    count: () => harness.mailboxCount(signed.accountId),
    /** The account's stored objects (see RelayHarness.shelf). */
    shelf: harness.shelf(signed.accountId),
    /** The relay ends this device's session (it expired, or another device
     *  signed it out): its next request answers 401. */
    async signOut() {
      if (session !== null) await harness.endSession(session);
    },
    /** Move the account to another plan (`POST /v1/admin/tier`, as billing does). */
    async setTier(tier: SyncTier) {
      const response = await harness.handle(
        new Request(`${RELAY_URL}/v1/admin/tier`, {
          method: "POST",
          body: JSON.stringify({ email, tier }),
          headers: { authorization: `Bearer ${ADMIN_TOKEN}`, "content-type": "application/json" },
        }),
      );
      if (!response.ok) throw new Error(`the tier change answered ${response.status}`);
    },
    /**
     * The relay client one run of the app builds over this device's session.
     * Once `alive()` turns false it starts no request: a process that died
     * sends nothing new, though a request already on the wire may still land.
     */
    clientFor(alive: () => boolean) {
      const guarded = ((input: RequestInfo | URL, init?: RequestInit) =>
        alive()
          ? network.fetch(input, init)
          : Promise.reject(new Error("the process that would send this request is gone"))) as typeof fetch;
      return createRelayClient({
        baseUrl: RELAY_URL,
        session: () => session,
        fetchFn: guarded,
        timeouts: options.timeouts,
      });
    },
    /** Sign in again (the user reconnects): a fresh session for the same account. */
    async signInAgain() {
      session = (await signIn(harness, email)).session;
    },
  });
}

export type RealRelay = Awaited<ReturnType<typeof realRelay>>;

/** Another device of the same account on the same relay. */
export function anotherDevice(relay: RealRelay, options: Omit<RealRelayOptions, "harness" | "email"> = {}) {
  return realRelay({ ...options, harness: relay.harness, email: relay.email });
}
