/**
 * The WebDAV sync backend, end to end below the engine: the app's transport
 * feed (`platform/sync/transport-feed.ts`) over the plugin's real session and
 * client (`plugins/webdav-sync/src`) over an in-memory WebDAV server — the
 * same server the plugin's own suite runs on. What the plugin worker and the
 * sandbox bridge add (message passing, codes surviving the bridge) is covered
 * by the plugin and desktop e2e suites; everything that decides what lands on
 * the server and what the engine reads back runs here as shipped.
 *
 * Between the client and the server sits a `FaultyDav`: what a real server
 * and network do that the in-memory server never would (507 when the disk is
 * full, 423 for a lock, 5xx bursts, a response lost after the write landed,
 * a PUT torn halfway on a server without atomic writes, a listed file whose
 * read still 404s).
 */
import { createWebdavClient, type WebdavFetch } from "@read-aware/plugin-webdav-sync/client";
import { fakeWebdavServer, type FakeWebdav } from "@read-aware/plugin-webdav-sync/testing/fake-webdav";
import { createWebdavTransportSession } from "@read-aware/plugin-webdav-sync/transport";
import {
  createTransportFeedRelay,
  type TransportFeedJournal,
  type TransportFeedStore,
} from "@/platform/sync/transport-feed";

export const DAV_BASE = "https://dav.test/ReadAware";

/** Where a feed cursor stands: its low 28 bits are the journal position, the
 *  rest a tag of the journal (transport-feed.ts POSITION_SPAN). */
export const feedCursorPosition = (cursor: number) => cursor % 2 ** 28;
const ENDPOINT_ID = "reader@dav.test/ReadAware";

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

export type DavRoute = { method: string; path: string };

/** Holds each request until a test lets it through, and decides its fate
 *  then (null: delivered as is) — as NetworkGate does for the relay. */
export type DavGate = (route: DavRoute, init: RequestInit) => Promise<DavFault | null>;
type DavRule = { matches: (route: DavRoute) => boolean; fault: DavFault; remaining: number };

const decodedPath = (url: string) =>
  new URL(url).pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => decodeURIComponent(segment))
    .join("/");

/** The wire between the plugin's client and the server, with faults by route. */
export class FaultyDav {
  readonly log: Array<{ method: string; path: string; outcome: number | DavFault["kind"] }> = [];
  private readonly rules: DavRule[] = [];
  /** When set, every exchange waits on it first (see DavGate). */
  gate: DavGate | null = null;

  constructor(private readonly server: FakeWebdav) {}

  /** `match` is "METHOD path-substring" ("PUT /events/"), or a predicate. */
  inject(match: string | ((route: DavRoute) => boolean), fault: DavFault, times = 1): this {
    const matches =
      typeof match === "function"
        ? match
        : (() => {
            const [method, fragment] = match.split(" ");
            return (route: DavRoute) => route.method === method && `/${route.path}`.includes(fragment);
          })();
    this.rules.push({ matches, fault, remaining: times });
    return this;
  }

  heal(): void {
    this.rules.length = 0;
  }

  readonly fetchFn: WebdavFetch = async (url, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const path = decodedPath(url);
    const gated = this.gate ? await this.gate({ method, path }, init) : null;
    const rule = this.rules.find((candidate) => candidate.remaining > 0 && candidate.matches({ method, path }));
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
  const server = fakeWebdavServer();
  const network = new FaultyDav(server);
  return {
    server,
    network,
    /**
     * A device's relay port: a fresh feed over the device's persisted
     * journal (`store`) — what the host builds after every restart. Once
     * `alive()` turns false it starts no request: a process that died sends
     * nothing new, though a request already on the wire may still land.
     */
    device(deviceId: string, store: TransportFeedStore = journalStore(), now?: () => number, alive = () => true) {
      const fetchFn: WebdavFetch = (url, init) =>
        alive()
          ? network.fetchFn(url, init)
          : Promise.reject(new Error("the process that would send this request is gone"));
      const client = createWebdavClient({
        baseUrl: DAV_BASE,
        username: "reader",
        password: "s3cret",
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
