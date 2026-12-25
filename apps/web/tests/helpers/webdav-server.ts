/**
 * A WebDAV server as the web suites reach it: the WebDAV plugin's own
 * in-memory server (`plugins/webdav-sync/tests/fake-webdav.ts`: GET,
 * create-only PUT, MOVE, DELETE, MKCOL, PROPFIND — the server the plugin's
 * own suite runs on), behind Basic authentication for one account and a
 * `FaultyDav` wire. The wire does what a real server and network do that the
 * in-memory server never would: an outage, 507 when the disk is full, 423 for
 * a lock, 5xx bursts, a response lost after the write landed, a PUT torn
 * halfway on a server without atomic writes, a listed file whose read still
 * 404s, and a request held while a test interleaves several devices.
 *
 * Two ways in, over the same server and wire:
 * - `installWebdavServer` answers the Tauri HTTP plugin's IPC commands
 *   (`@tauri-apps/plugin-http`, the Rust client a plugin's `network.fetch`
 *   goes through) for the integration suites, where the plugin's Worker, its
 *   client and transport, the host's network service, the sync engine and the
 *   transport feed run as in the app;
 * - `webdavFolder` hands the engine, fault and model-based suites a device's
 *   relay port: the app's transport feed (`platform/sync/transport-feed.ts`)
 *   over the plugin's real session and client. What the plugin worker and the
 *   sandbox bridge add (message passing, codes surviving the bridge) is the
 *   integration and desktop e2e suites' to cover.
 */
import type { SyncKeyMaterial } from "@read-aware/core";
import { createWebdavClient, type WebdavFetch } from "@read-aware/plugin-webdav-sync/client";
import { fakeWebdavServer, type FakeWebdav } from "@read-aware/plugin-webdav-sync/testing/fake-webdav";
import { createWebdavTransportSession } from "@read-aware/plugin-webdav-sync/transport";
import {
  createTransportFeedRelay,
  type TransportFeedJournal,
  type TransportFeedStore,
} from "@/platform/sync/transport-feed";
import { deriveMasterKey, makeKeyCheck, sealEvent, type KdfParams, type PlainEvent } from "@/platform/sync-envelope";
import { httpPluginRequest, type HttpPluginRequest } from "./http-plugin";
import type { NativeCall, NativeShell } from "./native-shell";

/** The account a server accepts, at the origin it answers on. */
export type WebdavAccount = { origin: string; username: string; password: string };

// ── The wire between a device and the server ──────────────────────────────────

export type DavFault =
  /** The request never reaches the server. */
  | { kind: "drop" }
  /** The server handles it; the response is lost. */
  | { kind: "lose-response" }
  /** The server answers this status instead, untouched (507, 423, 5xx, 429). */
  | { kind: "status"; status: number }
  /** A PUT stores the first half of its body, then the connection dies (a
   *  server without atomic writes). */
  | { kind: "torn-put" }
  /** A GET of a file the listing shows answers 404 (reads lagging listings). */
  | { kind: "absent" };

/** One request on the wire: its method and decoded path (`ReadAware/events/…`). */
export type DavRoute = { method: string; path: string };

/** Holds each request until a test lets it through, and decides its fate
 *  then (null: delivered as is) — as the relay's NetworkGate does. */
export type DavGate = (route: DavRoute, init: RequestInit) => Promise<DavFault | null>;
type DavRule = { matches: (route: DavRoute) => boolean; fault: DavFault; remaining: number };

const decodedPath = (url: string) =>
  new URL(url).pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => decodeURIComponent(segment))
    .join("/");

/** UTF-8 Basic credentials, as the plugin's client sends them. */
function basic(username: string, password: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(`${username}:${password}`)) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

/**
 * The wire between the plugin's client and the server, with faults by route,
 * then the server's Basic authentication for `account`.
 */
export class FaultyDav {
  readonly log: Array<{ method: string; path: string; outcome: number | DavFault["kind"] }> = [];
  /** When set, every exchange waits on it first (see DavGate). */
  gate: DavGate | null = null;
  private readonly rules: DavRule[] = [];

  constructor(
    private readonly server: FakeWebdav,
    private readonly account: { username: string; password: string },
  ) {}

  /** The account's password changes on the server: the old one is refused from now on. */
  changePassword(password: string): void {
    this.account.password = password;
  }

  /**
   * The next `times` exchanges matching `match` (all of them by default) go
   * wrong as `fault`, until the returned undo. `match` is "METHOD
   * path-substring" ("PUT /events/"), or a predicate. A newer rule on the
   * same request takes precedence while it lasts.
   */
  inject(
    match: string | ((route: DavRoute) => boolean),
    fault: DavFault,
    times = Number.POSITIVE_INFINITY,
  ): () => void {
    const matches =
      typeof match === "function"
        ? match
        : (() => {
            const [method, fragment] = match.split(" ");
            return (route: DavRoute) => route.method === method && `/${route.path}`.includes(fragment);
          })();
    const rule: DavRule = { matches, fault, remaining: times };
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

  readonly fetchFn: WebdavFetch = async (url, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const path = decodedPath(url);
    const gated = this.gate ? await this.gate({ method, path }, init) : null;
    const rule = gated
      ? null
      : this.rules.findLast((candidate) => candidate.remaining > 0 && candidate.matches({ method, path }));
    if (rule) rule.remaining -= 1;
    const fault = gated ?? rule?.fault;
    const record = (outcome: number | DavFault["kind"]) => this.log.push({ method, path, outcome });
    if (fault?.kind === "drop") {
      record("drop");
      throw new TypeError("network connection lost before the request was sent");
    }
    if (fault?.kind === "status") {
      record("status");
      return new Response(null, { status: fault.status });
    }
    if (new Headers(init.headers).get("authorization") !== basic(this.account.username, this.account.password)) {
      this.server.requests.push({ method, path });
      record(401);
      return new Response(null, { status: 401, headers: { "www-authenticate": 'Basic realm="dav"' } });
    }
    if (fault?.kind === "absent" && method === "GET") {
      record("absent");
      return new Response(null, { status: 404 });
    }
    if (fault?.kind === "torn-put" && method === "PUT" && init.body instanceof Uint8Array) {
      record("torn-put");
      // The server keeps what arrived before the connection died.
      this.server.files.set(path, init.body.slice(0, Math.floor(init.body.length / 2)));
      throw new TypeError("network connection lost mid-upload");
    }
    const response = await this.server.fetchFn(url, init);
    if (fault?.kind === "lose-response") {
      record("lose-response");
      throw new TypeError("network connection lost before the response arrived");
    }
    record(response.status);
    return response;
  };
}

// ── The server, its account and the other devices on it ──────────────────────

/**
 * Another device syncing through the same folder, with the plugin's own
 * transport session (straight to the server, signed in): it sets the folder's
 * passphrase and writes event batches, as that device's sync would.
 */
export type WebdavPeer = {
  /** The folder's master key, once this peer set the passphrase. */
  masterKey: Uint8Array | null;
  /** Sets the folder's passphrase, as the first device to connect does. */
  publishKeys(passphrase: string): Promise<Uint8Array>;
  /** Seals `events` and writes them as this device's next batch. */
  push(events: PlainEvent[]): Promise<void>;
};

export type WebdavServer = {
  /** What the server holds: decoded path → bytes, and its collections. */
  readonly files: FakeWebdav["files"];
  readonly collections: FakeWebdav["collections"];
  /** Every request that reached the server (authenticated or not), in order. */
  readonly requests: FakeWebdav["requests"];
  /** The wire to the server: its faults, gate and every exchange on it. */
  readonly network: FaultyDav;
  /** The account's password changes on the server: the old one is refused from now on. */
  changePassword(password: string): void;
  /**
   * The server is out of reach (`"unreachable"`: the request never gets an
   * answer, as a DNS or connection failure), answers every request with an
   * HTTP status, or (`null`) is back.
   */
  outage(outage: "unreachable" | number | null): void;
  /** Another device of `deviceId`, syncing through the folder at `root` (`https://…/dav/ReadAware`). */
  peer(deviceId: string, root: string): WebdavPeer;
};

const PEER_SALT = "d2ViZGF2LXBlZXItc2FsdA==";
/** Cheap Argon2id for the peer's key material: joining derives with it. */
const PEER_KDF: KdfParams = { algo: "argon2id", t: 1, m: 64, p: 1 };

/** A WebDAV server for `account`, with the wire every device reaches it over. */
export function webdavServer(account: WebdavAccount): WebdavServer {
  const dav = fakeWebdavServer();
  const network = new FaultyDav(dav, { username: account.username, password: account.password });
  let endOutage: (() => void) | null = null;
  return {
    files: dav.files,
    collections: dav.collections,
    requests: dav.requests,
    network,
    changePassword: (password) => network.changePassword(password),
    outage(next) {
      endOutage?.();
      endOutage =
        next === null
          ? null
          : network.inject(() => true, next === "unreachable" ? { kind: "drop" } : { kind: "status", status: next });
    },
    peer(deviceId, root) {
      // Another device's requests travel its own wire, not this one.
      const session = createWebdavTransportSession({
        client: createWebdavClient({
          baseUrl: root,
          username: account.username,
          password: account.password,
          fetchFn: dav.fetchFn,
        }),
        endpointId: `peer:${deviceId}`,
      });
      let batches = 0;
      const peer: WebdavPeer = {
        masterKey: null,
        async publishKeys(passphrase) {
          const key = deriveMasterKey(passphrase, PEER_SALT, PEER_KDF);
          const keys: SyncKeyMaterial = { kdfSalt: PEER_SALT, kdfParams: PEER_KDF, keyCheck: makeKeyCheck(key) };
          await session.putMetaIfAbsent("keys", new TextEncoder().encode(JSON.stringify(keys)));
          peer.masterKey = key;
          return key;
        },
        async push(events) {
          const key = peer.masterKey;
          if (!key) throw new Error("the peer has no master key: publish the keys first");
          await session.putEventBatch(
            deviceId,
            batches++,
            events.map((event) => sealEvent(key, event)),
          );
        },
      };
      return peer;
    },
  };
}

// ── The server behind the HTTP plugin, for the integration suites ─────────────

/**
 * Serves the WebDAV account `username`/`password` at `origin` through the
 * HTTP plugin's commands on `native`, and at each of `alsoAt`: the same
 * server under other addresses, as a home server is reached by its LAN
 * address from one device and by a domain from another. A request to any
 * other origin, or one the network loses, is refused as the Rust client
 * refuses an unreachable host.
 */
export function installWebdavServer(
  native: NativeShell,
  account: WebdavAccount,
  { alsoAt = [] }: { alsoAt?: readonly string[] } = {},
): WebdavServer {
  const server = webdavServer(account);
  const pending = new Map<number, HttpPluginRequest>();
  const bodies = new Map<number, Uint8Array[]>();
  let nextRid = 1;

  native
    .answer("plugin:http|fetch", (args: unknown, headers: NativeCall["headers"]) => {
      const rid = nextRid++;
      pending.set(rid, httpPluginRequest(args, headers));
      return rid;
    })
    .answer("plugin:http|fetch_send", async ({ rid }: { rid: number }) => {
      const config = pending.get(rid);
      pending.delete(rid);
      if (!config) throw "invalid request id";
      // The Rust client's own words for a host it cannot reach.
      const unreachable = `error sending request for url (${config.url})`;
      const url = new URL(config.url);
      if (url.origin !== account.origin && !alsoAt.includes(url.origin)) throw unreachable;
      // The server knows itself by one name: what reaches it by another is the same request.
      const served = `${account.origin}${url.pathname}${url.search}`;
      let response: Response;
      try {
        response = await server.network.fetchFn(served, {
          method: config.method,
          headers: new Headers(config.headers),
          body: config.body.length > 0 ? config.body.slice() : undefined,
        });
      } catch {
        // A connection the wire dropped or lost: the Rust client reports
        // every such failure in these words, whatever the cause.
        throw unreachable;
      }
      const body = new Uint8Array(await response.arrayBuffer());
      const responseRid = nextRid++;
      bodies.set(responseRid, body.length > 0 ? [body] : []);
      return {
        status: response.status,
        statusText: response.statusText,
        url: config.url,
        headers: [...response.headers.entries()],
        rid: responseRid,
      };
    })
    // A chunk ends with a flag byte: 0 more follows, 1 the body is over.
    .answer("plugin:http|fetch_read_body", ({ rid }: { rid: number }) => {
      const chunk = bodies.get(rid)?.shift();
      if (!chunk) {
        bodies.delete(rid);
        return [1];
      }
      return [...chunk, 0];
    })
    .answer("plugin:http|fetch_cancel", null)
    .answer("plugin:http|fetch_cancel_body", ({ rid }: { rid: number }) => {
      bodies.delete(rid);
      return null;
    });

  return server;
}

// ── A folder several devices sync through, for the engine suites ─────────────

export const DAV_BASE = "https://dav.test/ReadAware";
const DAV_ACCOUNT: WebdavAccount = { origin: "https://dav.test", username: "reader", password: "s3cret" };
const ENDPOINT_ID = "reader@dav.test/ReadAware";

/** Where a feed cursor stands: its low 28 bits are the journal position, the
 *  rest a tag of the journal (transport-feed.ts POSITION_SPAN). */
export const feedCursorPosition = (cursor: number) => cursor % 2 ** 28;

/** A journal store as the host keeps it (a KV row), surviving restarts. */
export function journalStore(): TransportFeedStore & { journal: TransportFeedJournal | null } {
  const holder: { journal: TransportFeedJournal | null } = { journal: null };
  return {
    get journal() {
      return holder.journal;
    },
    set journal(value) {
      holder.journal = value;
    },
    load: () => (holder.journal ? (JSON.parse(JSON.stringify(holder.journal)) as TransportFeedJournal) : null),
    save(journal) {
      holder.journal = JSON.parse(JSON.stringify(journal)) as TransportFeedJournal;
    },
  };
}

/** One WebDAV folder several devices sync through. */
export function webdavFolder() {
  const server = webdavServer(DAV_ACCOUNT);
  return {
    server,
    network: server.network,
    /**
     * A device's relay port: a fresh feed over the device's persisted
     * journal (`store`) — what the host builds after every restart. Once
     * `alive()` turns false it starts no request: a process that died sends
     * nothing new, though a request already on the wire may still land.
     */
    device(deviceId: string, store: TransportFeedStore = journalStore(), now?: () => number, alive = () => true) {
      const fetchFn: WebdavFetch = (url, init) =>
        alive()
          ? server.network.fetchFn(url, init)
          : Promise.reject(new Error("the process that would send this request is gone"));
      const client = createWebdavClient({
        baseUrl: DAV_BASE,
        username: DAV_ACCOUNT.username,
        password: DAV_ACCOUNT.password,
        fetchFn,
        // Generous: a model-based suite holds requests while it interleaves.
        timeoutMs: 600_000,
      });
      const session = createWebdavTransportSession({ client, endpointId: ENDPOINT_ID });
      return createTransportFeedRelay({ session: async () => session, deviceId, endpointId: ENDPOINT_ID, store, now });
    },
  };
}

export type WebdavFolder = ReturnType<typeof webdavFolder>;
