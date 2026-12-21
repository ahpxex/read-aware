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
import type { AccountDevice, SyncKeyMaterial } from "@read-aware/core";
import { login, makeRelay } from "../../../relay/test/harness";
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
