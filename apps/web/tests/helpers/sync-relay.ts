/**
 * The ReadAware relay as the web suites reach it: the relay's own router
 * (`apps/relay`, its real SQL over bun:sqlite — `apps/relay/test/harness.ts`,
 * the harness the relay's own suite runs on) answering the app's HTTP
 * requests at the one boundary the app has with it, `fetch`. Only R2 is a Map
 * inside the harness. What the relay says (an account's plan, its devices,
 * the mailbox, a 401 for a signed-out session, a full quota, status and error
 * codes, idempotency, versioned blob parts, the deletion feed) is the relay's
 * own answer, not a test's guess at it.
 *
 * Two ways in, over the same relay and the same wire:
 * - `installRelay` puts the relay behind the page's global `fetch` (and the
 *   doorbell behind `WebSocket`) for the integration suites, where the app
 *   builds its own relay client, sync engine and scheduler as on the desktop;
 * - `realRelay` hands one signed-in device's relay client (the engine's
 *   relay port, `platform/sync/relay-client.ts`) to the engine, fault and
 *   model-based suites, which drive the engine directly.
 *
 * Between the app and the relay sits a `FaultyNetwork`: what a real network
 * and a real server do to an exchange that the relay's code cannot be asked
 * to do — the network gone, a response lost after the relay committed, a
 * deadline that passes, a truncated body, a 5xx burst or rate limit from a
 * proxy, another service answering on the relay's address, an old response
 * replayed — and a request held on its way, so a test sees the app mid-cycle
 * or interleaves several devices' requests in the order it picks.
 *
 * Other devices of the account are `peer`s (signed in on the same relay, they
 * publish key material, push sealed events and sign devices out through the
 * relay's HTTP API, as another ReadAware install would) or, for the engine
 * suites, `anotherDevice`s with a relay client and wire of their own.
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

/** The relay's address: the app's own default, so a test sets nothing up. */
const RELAY = new URL(DEFAULT_RELAY_URL).origin;
/** The operator secret the in-process relay accepts on its admin routes. */
const ADMIN_TOKEN = "relay-suite-admin-token";

export type RelayServer = ReturnType<typeof makeRelay>;
export type RelayServerConfig = Parameters<typeof makeRelay>[0];

/** A relay in process: its router, its SQL, its clock and request budget. */
export function startRelay(config: RelayServerConfig = {}): RelayServer {
  // Devices and peers sign in through the same door: a test's handful of
  // sign-ins must not trip the per-address limit meant for abuse.
  return makeRelay({ adminToken: ADMIN_TOKEN, authMailPerEmailPer15Min: 100, ...config });
}

/** A device signed in to `email`'s account (the magic-link round trip, echoed). */
export async function signIn(
  server: RelayServer,
  email: string,
  device?: { name: string | null; platform: string },
): Promise<{ session: string; accountId: string; email: string }> {
  const signed = await login(server.handle, email, device);
  return { session: signed.session, accountId: signed.accountId, email: signed.email };
}

// ── The wire between a device and the relay ───────────────────────────────────

/** One request a device made, as the wire sees it. */
export type RelayRequest = {
  method: string;
  /** The URL's path, without the query (`url` has it). */
  path: string;
  url: URL;
  /** The session the request was made with, if any. */
  session: string | null;
};

/** How a faulted exchange goes wrong. */
export type NetworkFault =
  /** The request never reaches the relay; fetch rejects as a browser's does. */
  | { kind: "drop" }
  /** The relay handles the request (and commits it); the response is lost. */
  | { kind: "lose-response" }
  /** The relay handles it; the client's own deadline passes before any answer. */
  | { kind: "timeout" }
  /** A server or proxy answers instead of the relay (5xx, 429), uncommitted,
   *  with the relay's wire code and `Retry-After` when given. */
  | { kind: "status"; status: number; code?: RelayErrorCode; error?: string; retryAfterSeconds?: number }
  /** Something else answers on the relay's own address (a proxy answering in its place, a wrong relay URL). */
  | { kind: "html" }
  /** The network redirects the request to its sign-in page on another origin (a captive portal). */
  | { kind: "sign-in-page" }
  /** The relay handles it; the body arrives cut off halfway. */
  | { kind: "truncate" }
  /** The last response to the same URL is delivered again instead (a GET answered twice). */
  | { kind: "replay" };

/**
 * Which requests a fault or hold applies to: a method and a prefix of the
 * path with its query (`/v1/events`, `/v1/events?`) or a pattern over it,
 * or any test of the request.
 */
export type RelayRoute = { method?: string; path: string | RegExp } | ((request: RelayRequest) => boolean);

/** One exchange on the wire and how it ended: the relay's status, or the fault that intervened. */
export type RelayExchange = RelayRequest & { outcome: "pending" | number | NetworkFault["kind"] };

/**
 * Holds each request until a test lets it through, and decides its fate then
 * (null: delivered as is). A model-based suite uses it to interleave several
 * devices' requests in an order it picks and to fail the ones it picks.
 */
export type NetworkGate = (request: RelayRequest, body: Request) => Promise<NetworkFault | null>;

function routeMatches(route: RelayRoute, request: RelayRequest): boolean {
  if (typeof route === "function") return route(request);
  if (route.method && route.method !== request.method) return false;
  const target = `${request.path}${request.url.search}`;
  return typeof route.path === "string" ? target.startsWith(route.path) : route.path.test(target);
}

type ResponseCopy = { status: number; headers: Headers; body: Uint8Array };

/** A copy of a response whose body can be read again (the original is consumed). */
async function snapshotResponse(response: Response): Promise<ResponseCopy> {
  return {
    status: response.status,
    headers: new Headers(response.headers),
    body: new Uint8Array(await response.arrayBuffer()),
  };
}

const rebuild = (copy: ResponseCopy, body = copy.body) =>
  new Response(copy.status === 204 || copy.status === 304 ? null : body.slice(), {
    status: copy.status,
    headers: copy.headers,
  });

function statusResponse(fault: Extract<NetworkFault, { kind: "status" }>): Response {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (fault.retryAfterSeconds !== undefined) headers["retry-after"] = String(fault.retryAfterSeconds);
  return new Response(JSON.stringify({ error: fault.error ?? `status ${fault.status}`, code: fault.code }), {
    status: fault.status,
    headers,
  });
}

const htmlResponse = () =>
  new Response("<!doctype html><title>Blocked by your network's proxy</title>", {
    status: 200,
    headers: { "content-type": "text/html" },
  });

function signInPageResponse(): Response {
  const page = new Response("<!doctype html><title>Sign in to the network</title>", {
    status: 200,
    headers: { "content-type": "text/html" },
  });
  // What fetch reports after following the network's redirect to its portal.
  Object.defineProperty(page, "redirected", { value: true });
  Object.defineProperty(page, "url", { value: "http://portal.network.example/login" });
  return page;
}

type FaultRule = { route: RelayRoute; fault: NetworkFault; remaining: number };
type Hold = { route: RelayRoute; gate: PromiseWithResolvers<void>; arrived: PromiseWithResolvers<void> };

/**
 * The wire between a device and the relay. Without faults, holds or a gate it
 * is a plain in-process call; `log` records every exchange, in the order the
 * requests were made, and how each ended.
 */
export class FaultyNetwork {
  readonly log: RelayExchange[] = [];
  /** When set, every exchange waits on it first (see NetworkGate). */
  gate: NetworkGate | null = null;
  private readonly rules: FaultRule[] = [];
  private readonly holds: Hold[] = [];
  /** Held requests that arrived and wait for their release. */
  private readonly waiting: Hold[] = [];
  private readonly lastResponses = new Map<string, ResponseCopy>();

  constructor(private readonly upstream: (request: Request) => Promise<Response>) {}

  /**
   * The next `times` exchanges on `route` (all of them by default) go wrong
   * as `fault`, until the returned undo. A newer rule on the same request
   * takes precedence while it lasts.
   */
  inject(route: RelayRoute, fault: NetworkFault, times = Number.POSITIVE_INFINITY): () => void {
    const rule: FaultRule = { route, fault, remaining: times };
    this.rules.push(rule);
    return () => {
      const at = this.rules.indexOf(rule);
      if (at >= 0) this.rules.splice(at, 1);
    };
  }

  /** Drops every fault rule. */
  heal(): void {
    this.rules.length = 0;
  }

  /**
   * The next request to `route` waits until `release()`: `arrived` settles
   * when it is held.
   */
  hold(route: RelayRoute): { arrived: Promise<void>; release(): void } {
    const entry: Hold = { route, gate: Promise.withResolvers<void>(), arrived: Promise.withResolvers<void>() };
    this.holds.push(entry);
    return { arrived: entry.arrived.promise, release: () => entry.gate.resolve() };
  }

  /**
   * Lets every held request go on and drops the holds still waiting for one.
   * A test's cleanup calls it before stopping the device, whose last cycle
   * may be waiting on a hold a failed assertion never released.
   */
  releaseHolds(): void {
    for (const entry of [...this.holds.splice(0), ...this.waiting.splice(0)]) entry.gate.resolve();
  }

  /** The exchanges on `route` so far, in order. */
  exchanges(route: RelayRoute): RelayExchange[] {
    return this.log.filter((exchange) => routeMatches(route, exchange));
  }

  readonly fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const session = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? null;
    const exchange: RelayExchange = { method: request.method, path: url.pathname, url, session, outcome: "pending" };
    this.log.push(exchange);
    const held = this.holds.findIndex((entry) => routeMatches(entry.route, exchange));
    if (held >= 0) {
      const [entry] = this.holds.splice(held, 1);
      this.waiting.push(entry!);
      entry!.arrived.resolve();
      await entry!.gate.promise;
    }
    let fault = this.gate
      ? await this.gate({ method: exchange.method, path: url.pathname, url, session }, request.clone())
      : null;
    if (!fault) {
      const rule = this.rules.findLast(
        (candidate) => candidate.remaining > 0 && routeMatches(candidate.route, exchange),
      );
      if (rule) {
        rule.remaining -= 1;
        fault = rule.fault;
      }
    }
    const urlKey = `${request.method} ${url.pathname}${url.search}`;

    if (fault?.kind === "drop") {
      exchange.outcome = "drop";
      throw new TypeError("Failed to fetch");
    }
    if (fault?.kind === "status") {
      exchange.outcome = "status";
      return statusResponse(fault);
    }
    if (fault?.kind === "html") {
      exchange.outcome = "html";
      return htmlResponse();
    }
    if (fault?.kind === "sign-in-page") {
      exchange.outcome = "sign-in-page";
      return signInPageResponse();
    }
    if (fault?.kind === "replay") {
      const previous = this.lastResponses.get(urlKey);
      if (previous) {
        exchange.outcome = "replay";
        return rebuild(previous);
      }
    }

    const copy = await snapshotResponse(await this.upstream(request));
    if (request.method === "GET" && copy.status >= 200 && copy.status < 300) this.lastResponses.set(urlKey, copy);

    if (fault?.kind === "lose-response") {
      exchange.outcome = "lose-response";
      throw new TypeError("Failed to fetch");
    }
    if (fault?.kind === "timeout") {
      exchange.outcome = "timeout";
      // What the relay client throws when its own deadline passes: the same
      // error, so the caller cannot tell the two apart (relay-client.ts).
      throw new RelayTimeoutError(request.method, url.pathname, "response", 30_000);
    }
    if (fault?.kind === "truncate") {
      exchange.outcome = "truncate";
      return rebuild(copy, copy.body.slice(0, Math.floor(copy.body.length / 2)));
    }
    exchange.outcome = copy.status;
    return rebuild(copy);
  }) as typeof fetch;
}

// ── The relay behind the page's fetch, for the integration suites ─────────────

/** Cheap Argon2id for key material a peer publishes: joining derives with it. */
export const PEER_KDF: KdfParams = { algo: "argon2id", t: 1, m: 64, p: 1 };
const PEER_SALT = "cGVlci1zYWx0LXBlZXItc2FsdA==";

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
  readonly server: RelayServer;
  /** The app's wire to the relay: its faults, holds and every exchange on it. */
  readonly network: FaultyNetwork;
  /** A device of `email` signed in elsewhere (named `name` in the device list). */
  peer(email: string, name?: string): Promise<Peer>;
  /** Another device wrote: every open doorbell rings. */
  ring(): void;
  /** The app's doorbell sockets that are open now. */
  readonly openDoorbells: number;
  /** Puts `fetch` and `WebSocket` back; fails the test if the app fetched beyond the relay. */
  restore(): void;
};

/**
 * Installs the relay behind `fetch` (and the doorbell behind `WebSocket`)
 * until `restore()`. Any request to another origin fails the test: sync
 * talks to the relay and to nothing else.
 */
export function installRelay(config: RelayServerConfig = {}): TestRelay {
  const server = startRelay(config);
  const network = new FaultyNetwork((request) => server.handle(request));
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
    if (new URL(request.url).origin !== RELAY) {
      strays.push(`${request.method} ${request.url}`);
      throw new TypeError("Failed to fetch");
    }
    return network.fetch(request);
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

  return {
    server,
    network,
    async peer(email, name = "Reader's iPhone") {
      const signedIn = await signIn(server, email, { name, platform: "ios" });
      // Another device's requests travel its own wire, not the app's.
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
    ring() {
      for (const socket of sockets)
        if (!socket.closed) socket.onmessage?.({ data: JSON.stringify({ type: "changed", seq: 0 }) });
    },
    get openDoorbells() {
      return sockets.filter((socket) => !socket.closed).length;
    },
    restore() {
      network.releaseHolds();
      network.heal();
      for (const socket of sockets) socket.close();
      globalThis.fetch = savedFetch;
      if (savedSocket) Object.defineProperty(globalThis, "WebSocket", savedSocket);
      else Reflect.deleteProperty(globalThis, "WebSocket");
      if (strays.length > 0) throw new Error(`the app fetched beyond the relay: ${strays.join(", ")}`);
    },
  };
}

/** The base64 the app keeps a master key as (`sync.master-key`). */
export const masterKeyBase64 = toBase64;

// ── One device's relay client, for the engine suites ──────────────────────────

export type RealRelayOptions = {
  config?: RelayServerConfig;
  /** Reuse a relay (another device of the same or another account). */
  server?: RelayServer;
  email?: string;
  timeouts?: Partial<RelayTimeouts>;
};

/**
 * A signed-in device's relay client against an in-process relay, with the
 * wire between them and the account's state to inspect. It IS the engine's
 * relay port: the client the scheduler builds (`syncRelayClient`).
 */
export async function realRelay(options: RealRelayOptions = {}) {
  const server = options.server ?? startRelay(options.config);
  const email = options.email ?? "reader@example.com";
  const signed = await signIn(server, email);
  let session: string | null = signed.session;
  const network = new FaultyNetwork((request) => server.handle(request));
  const client = createRelayClient({
    baseUrl: RELAY,
    session: () => session,
    fetchFn: network.fetch,
    timeouts: options.timeouts,
  });
  return Object.assign(client, {
    server,
    network,
    email,
    accountId: signed.accountId,
    /** Events the account's mailbox holds. */
    count: () => server.mailboxEventRows(signed.accountId),
    /** The account's stored objects (see the harness's `shelf`). */
    shelf: server.shelf(signed.accountId),
    /** The relay ends this device's session (it expired, or another device
     *  signed it out): its next request answers 401. */
    async signOut() {
      if (session !== null) await server.endSession(session);
    },
    /** Move the account to another plan (`POST /v1/admin/tier`, as billing does). */
    async setTier(tier: SyncTier) {
      const response = await server.handle(
        new Request(`${RELAY}/v1/admin/tier`, {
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
        baseUrl: RELAY,
        session: () => session,
        fetchFn: guarded,
        timeouts: options.timeouts,
      });
    },
    /** Sign in again (the user reconnects): a fresh session for the same account. */
    async signInAgain() {
      session = (await signIn(server, email)).session;
    },
  });
}

export type RealRelay = Awaited<ReturnType<typeof realRelay>>;

/** Another device of the same account on the same relay, with a wire of its own. */
export function anotherDevice(relay: RealRelay, options: Omit<RealRelayOptions, "server" | "email"> = {}) {
  return realRelay({ ...options, server: relay.server, email: relay.email });
}
