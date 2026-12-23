/**
 * A fault-injecting HTTP proxy between the apps and a sync server (the local
 * relay or the fake WebDAV server). Each device gets its own lane: a port of
 * its own that forwards to the server, so a test can break one device's
 * network without touching the others'. A device is pointed at its lane by
 * `launchReadAware({ relay: lane.origin })`. WebDAV devices share one lane
 * (its URL in the plugin's settings): those settings roam with the library,
 * so every device must know the server by the same address.
 *
 * It speaks HTTP/1.1 on raw sockets rather than through `Bun.serve`, because
 * the faults that matter happen below a response: a connection cut before
 * the request reaches the server, an answer lost after the server committed
 * the request, a body that stops halfway. A WebSocket upgrade (the relay's
 * doorbell) becomes a byte tunnel to the server, cut when its lane goes
 * offline.
 *
 * What a test can do to a lane:
 * - `inject(match, fault)`: the next matching request(s) meet a fault:
 *   `status` (answered here, never reaching the server), `reset` (cut before
 *   forwarding), `lose-response` (forwarded and committed, the answer never
 *   arrives), `truncate` (the answer stops partway), `delay`, or `hold` (wait,
 *   before forwarding or after the server answered, until `release()`; a test
 *   kills the app while it waits).
 * - `offline = true`: every connection of the lane is cut and new ones are
 *   refused until it is set back, as a device that lost its network.
 * - `chaos(…)`: faults drawn at random, from a fixed seed, for a soak.
 * - `log`: every exchange with what happened to it.
 */
import type { Socket, TCPSocketListener } from "bun";

/** What a matching request meets instead of a plain forward. */
export type Fault =
  /** Answered by the proxy with this status, as the server's own CORS headers would carry it. */
  | { kind: "status"; status: number; retryAfterSeconds?: number }
  /** The connection is cut before the request is forwarded: the server never sees it. */
  | { kind: "reset" }
  /** Forwarded and answered by the server, then the connection is cut before any of the answer. */
  | { kind: "lose-response" }
  /**
   * Forwarded and answered; the answer's body stops after `keep` (a fraction,
   * ½ by default) and the connection closes, as when the server dies
   * mid-answer. It closes in order (FIN), after the kept bytes: a reset there
   * would drop kept bytes still on their way, and WebKit, reading a large
   * answer slower than it arrives, loses such a reset and waits on the body
   * until the app's own deadline.
   */
  | { kind: "truncate"; keep?: number }
  /** Forwarded after `ms`. */
  | { kind: "delay"; ms: number }
  /**
   * Waits until the injection's `release()`: before forwarding (`request`),
   * or after the server answered and before the answer is sent (`response`,
   * the default: the server has committed whatever the request did).
   */
  | { kind: "hold"; at?: "request" | "response" };

export type FaultKind = Fault["kind"] | "offline";

/** Which requests an injection applies to; both parts must match when given. */
export interface RequestMatch {
  method?: string;
  /** Matched against the path with its query, e.g. `/v1/events?after=3&limit=500`. */
  path?: RegExp;
}

/** One request the lane saw, and what became of it. */
export interface Exchange {
  method: string;
  path: string;
  /** The status sent to the app; null when it got no answer (a fault, or the device went offline). */
  status: number | null;
  fault: FaultKind | null;
  at: number;
}

export interface InjectOptions {
  /** How many matching requests meet the fault; 1 by default, `Infinity` until removed. */
  times?: number;
}

/** A fault waiting for, or applied to, matching requests. */
export class Injection {
  hits = 0;
  private released = false;
  private releaseWaiters: Array<() => void> = [];
  private hitWaiters: Array<{ count: number; resolve: () => void }> = [];

  constructor(
    readonly match: RequestMatch,
    readonly fault: Fault,
    public remaining: number,
  ) {}

  /** Lets held exchanges go on, now and from now on. */
  release(): void {
    this.released = true;
    for (const resolve of this.releaseWaiters.splice(0)) resolve();
  }

  /** Resolves once `count` requests have met this fault. */
  async waitForHits(count = 1, timeout = 60_000): Promise<void> {
    if (this.hits >= count) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              `${describeMatch(this.match)} met the ${this.fault.kind} fault ${this.hits} of ${count} times within ${timeout} ms`,
            ),
          ),
        timeout,
      );
      this.hitWaiters.push({
        count,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      });
    });
  }

  /** @internal */
  recordHit(): void {
    this.hits += 1;
    this.remaining -= 1;
    for (const waiter of [...this.hitWaiters]) {
      if (this.hits >= waiter.count) {
        this.hitWaiters.splice(this.hitWaiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    }
  }

  /** @internal */
  whenReleased(): Promise<void> {
    if (this.released) return Promise.resolve();
    return new Promise((resolve) => this.releaseWaiters.push(resolve));
  }
}

/** Random faults for a soak: each request meets one of `faults` with probability `rate`. */
export interface Chaos {
  /** Fixes the sequence of draws, so a failing soak can be told apart from a flaky one. */
  seed: number;
  rate: number;
  faults: Fault[];
}

/** Bytes queued for a socket that could not take them yet; sent on `drain`. */
class Outbox {
  private queue: Uint8Array[] = [];
  private flushed: Array<() => void> = [];
  closed = false;

  constructor(private readonly socket: () => Socket<SocketData> | null) {}

  /** Writes `bytes`, resolving once the socket has taken all of them (or closed). */
  send(bytes: Uint8Array): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.queue.push(bytes);
    this.flush();
    if (this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.flushed.push(resolve));
  }

  flush(): void {
    const socket = this.socket();
    while (socket && !this.closed && this.queue.length > 0) {
      const chunk = this.queue[0]!;
      const written = socket.write(chunk);
      if (written < 0) {
        this.close();
        return;
      }
      if (written < chunk.byteLength) {
        this.queue[0] = chunk.subarray(written);
        return;
      }
      this.queue.shift();
    }
    if (this.queue.length === 0) for (const resolve of this.flushed.splice(0)) resolve();
  }

  close(): void {
    this.closed = true;
    this.queue = [];
    for (const resolve of this.flushed.splice(0)) resolve();
  }
}

interface SocketData {
  lane: ProxyLane;
  outbox: Outbox;
  /** Bytes received and not yet parsed into a request. */
  buffer: Buffer;
  busy: boolean;
  closed: boolean;
  /** Resolves when the socket closes, for waits that must end with it. */
  gone: Promise<void>;
  markGone: () => void;
  /** The other end of a WebSocket tunnel. */
  peer: Socket<SocketData> | null;
}

/** A parsed request: its head and its complete body. */
interface ParsedRequest {
  method: string;
  path: string;
  headers: Array<[string, string]>;
  body: Uint8Array;
  /** The raw head, for a WebSocket upgrade that is tunnelled as it came. */
  rawHead: Buffer;
  upgrade: boolean;
}

/** One device's way to the server. */
export class ProxyLane {
  readonly log: Exchange[] = [];
  private injections: Injection[] = [];
  private sockets = new Set<Socket<SocketData>>();
  private isOffline = false;
  private chaosState: { chaos: Chaos; random: () => number } | null = null;
  /** The server's own CORS headers, from its last answer, for the answers the proxy makes up. */
  private corsHeaders: Array<[string, string]> = [["access-control-allow-origin", "*"]];
  private listener: TCPSocketListener<SocketData> | null = null;
  private offlineWaiters: Array<() => void> = [];

  constructor(
    readonly name: string,
    private readonly upstream: URL,
  ) {}

  /** @internal */
  attach(listener: TCPSocketListener<SocketData>): void {
    this.listener = listener;
  }

  /** The origin the device talks to (its relay URL). */
  get origin(): string {
    return `http://127.0.0.1:${this.listener?.port}`;
  }

  /** The URL of `path` on this lane, e.g. a WebDAV server's `/dav`. */
  url(path: string): string {
    return `${this.origin}${path}`;
  }

  get offline(): boolean {
    return this.isOffline;
  }

  /** Cuts every connection of this device and refuses new ones until set back to false. */
  set offline(value: boolean) {
    this.isOffline = value;
    if (!value) return;
    for (const socket of [...this.sockets]) socket.terminate();
    for (const resolve of this.offlineWaiters.splice(0)) resolve();
  }

  /** The next `times` requests matching `match` meet `fault`. */
  inject(match: RequestMatch, fault: Fault, options: InjectOptions = {}): Injection {
    const injection = new Injection(match, fault, options.times ?? 1);
    this.injections.push(injection);
    return injection;
  }

  /** Random faults from now on, or none again with `null`. */
  chaos(chaos: Chaos | null): void {
    this.chaosState = chaos ? { chaos, random: seededRandom(chaos.seed) } : null;
  }

  /** Removes every injection and the chaos, releasing whatever they held. */
  clear(): void {
    for (const injection of this.injections.splice(0)) injection.release();
    this.chaosState = null;
  }

  /** The exchanges that match, in order. */
  exchanges(match: RequestMatch = {}): Exchange[] {
    return this.log.filter((exchange) => matches(match, exchange.method, exchange.path));
  }

  /** @internal */
  onOpen(socket: Socket<SocketData>): void {
    if (this.isOffline) {
      socket.terminate();
      return;
    }
    this.sockets.add(socket);
  }

  /** @internal */
  onClose(socket: Socket<SocketData>): void {
    this.sockets.delete(socket);
  }

  /** @internal Tracks a tunnel's server side, so going offline cuts it too. */
  track(socket: Socket<SocketData>): void {
    this.sockets.add(socket);
  }

  /** @internal Which fault, if any, this request meets. */
  draw(method: string, path: string): { fault: Fault; injection: Injection | null } | null {
    const injection = this.injections.find((candidate) => candidate.remaining > 0 && applies(candidate, method, path));
    if (injection) {
      injection.recordHit();
      if (injection.remaining <= 0 && injection.fault.kind !== "hold") {
        this.injections.splice(this.injections.indexOf(injection), 1);
      }
      return { fault: injection.fault, injection };
    }
    const state = this.chaosState;
    if (!state || method === "OPTIONS") return null;
    if (state.random() >= state.chaos.rate) return null;
    const fault = state.chaos.faults[Math.floor(state.random() * state.chaos.faults.length)];
    return fault ? { fault, injection: null } : null;
  }

  /** @internal Resolves when the lane goes offline. */
  wentOffline(): Promise<void> {
    if (this.isOffline) return Promise.resolve();
    return new Promise((resolve) => this.offlineWaiters.push(resolve));
  }

  /** @internal */
  rememberCors(headers: Headers): void {
    const cors: Array<[string, string]> = [];
    headers.forEach((value, key) => {
      if (key.toLowerCase().startsWith("access-control-")) cors.push([key, value]);
    });
    if (cors.length > 0) this.corsHeaders = cors;
  }

  /** @internal */
  cors(): Array<[string, string]> {
    return this.corsHeaders;
  }

  /** @internal */
  get upstreamUrl(): URL {
    return this.upstream;
  }

  /** @internal */
  stop(): void {
    this.clear();
    for (const socket of [...this.sockets]) socket.terminate();
    this.listener?.stop(true);
  }
}

export class FaultProxy {
  private readonly lanes: ProxyLane[] = [];

  private constructor(private readonly upstream: URL) {}

  /** A proxy to `upstream` (an origin, e.g. the local relay's). */
  static start(upstream: string): FaultProxy {
    return new FaultProxy(new URL(upstream));
  }

  /**
   * Opens a lane for one device, on a port of its own: a free one, or `port`
   * for a device that must find its lane where it was in an earlier run.
   */
  lane(name: string, port = 0): ProxyLane {
    const lane = new ProxyLane(name, this.upstream);
    const listener = Bun.listen<SocketData>({
      hostname: "127.0.0.1",
      port,
      socket: {
        open(socket) {
          socket.data = newSocketData(lane, socket);
          lane.onOpen(socket);
        },
        data(socket, chunk) {
          const data = socket.data;
          if (data.peer) {
            void data.peer.data.outbox.send(new Uint8Array(chunk));
            return;
          }
          data.buffer = data.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([data.buffer, chunk]);
          void serveNext(socket);
        },
        drain(socket) {
          socket.data.outbox.flush();
        },
        close(socket) {
          closed(socket);
          lane.onClose(socket);
        },
        error(socket) {
          closed(socket);
          lane.onClose(socket);
        },
      },
    });
    lane.attach(listener);
    this.lanes.push(lane);
    return lane;
  }

  stop(): void {
    for (const lane of this.lanes.splice(0)) lane.stop();
  }
}

function newSocketData(lane: ProxyLane, socket: Socket<SocketData>): SocketData {
  let markGone!: () => void;
  const gone = new Promise<void>((resolve) => {
    markGone = resolve;
  });
  let current: Socket<SocketData> | null = socket;
  const data: SocketData = {
    lane,
    outbox: new Outbox(() => current),
    buffer: Buffer.alloc(0),
    busy: false,
    closed: false,
    gone,
    markGone: () => {
      current = null;
      markGone();
    },
    peer: null,
  };
  return data;
}

function closed(socket: Socket<SocketData>): void {
  const data = socket.data;
  if (!data || data.closed) return;
  data.closed = true;
  data.outbox.close();
  data.markGone();
  const peer = data.peer;
  data.peer = null;
  if (peer && !peer.data.closed) peer.terminate();
}

/** Parses and serves the requests buffered on a connection, one at a time. */
async function serveNext(socket: Socket<SocketData>): Promise<void> {
  const data = socket.data;
  if (data.busy) return;
  data.busy = true;
  try {
    for (;;) {
      if (data.closed) return;
      const request = parseRequest(data);
      if (!request) return;
      if (request.upgrade) {
        await tunnel(socket, request);
        return;
      }
      await serve(socket, request);
    }
  } catch (error) {
    console.error(`fault proxy (${data.lane.name}):`, error);
    socket.terminate();
  } finally {
    data.busy = false;
  }
}

/** Takes one complete request off the connection's buffer, or null while it is incomplete. */
function parseRequest(data: SocketData): ParsedRequest | null {
  const buffer = data.buffer;
  const headEnd = buffer.indexOf("\r\n\r\n");
  if (headEnd < 0) return null;
  const rawHead = buffer.subarray(0, headEnd + 4);
  const [requestLine = "", ...lines] = buffer.subarray(0, headEnd).toString("latin1").split("\r\n");
  const [method = "GET", path = "/"] = requestLine.split(" ");
  const headers: Array<[string, string]> = lines.map((line) => {
    const colon = line.indexOf(":");
    return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
  });
  const header = (name: string) => headers.find(([key]) => key.toLowerCase() === name)?.[1];
  const upgrade = (header("upgrade") ?? "").toLowerCase() === "websocket";
  if (upgrade) {
    data.buffer = buffer.subarray(headEnd + 4);
    return { method, path, headers, body: new Uint8Array(0), rawHead: Buffer.from(rawHead), upgrade };
  }
  let body: Uint8Array;
  let end: number;
  if ((header("transfer-encoding") ?? "").toLowerCase().includes("chunked")) {
    const decoded = decodeChunked(buffer, headEnd + 4);
    if (!decoded) return null;
    ({ body, end } = decoded);
  } else {
    const length = Number(header("content-length") ?? 0);
    end = headEnd + 4 + length;
    if (buffer.length < end) return null;
    body = new Uint8Array(buffer.subarray(headEnd + 4, end));
  }
  data.buffer = buffer.subarray(end);
  return { method, path, headers, body, rawHead: Buffer.from(rawHead), upgrade };
}

/** A chunked body starting at `start`, and where it ends; null while incomplete. */
function decodeChunked(buffer: Buffer, start: number): { body: Uint8Array; end: number } | null {
  const chunks: Buffer[] = [];
  let at = start;
  for (;;) {
    const lineEnd = buffer.indexOf("\r\n", at);
    if (lineEnd < 0) return null;
    const size = Number.parseInt(buffer.subarray(at, lineEnd).toString("latin1"), 16);
    if (Number.isNaN(size)) throw new Error("malformed chunked request body");
    const chunkStart = lineEnd + 2;
    if (size === 0) {
      const trailerEnd = buffer.indexOf("\r\n\r\n", lineEnd);
      if (trailerEnd >= 0) return { body: new Uint8Array(Buffer.concat(chunks)), end: trailerEnd + 4 };
      if (buffer.length < chunkStart + 2) return null;
      return { body: new Uint8Array(Buffer.concat(chunks)), end: chunkStart + 2 };
    }
    if (buffer.length < chunkStart + size + 2) return null;
    chunks.push(buffer.subarray(chunkStart, chunkStart + size));
    at = chunkStart + size + 2;
  }
}

/** Headers that belong to one connection, not to the exchange. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "content-length",
  "host",
  "accept-encoding",
  "content-encoding",
  "upgrade",
  "te",
  "trailer",
]);

/** Serves one request: meets its fault, if any, and forwards it unless the fault answers instead. */
async function serve(socket: Socket<SocketData>, request: ParsedRequest): Promise<void> {
  const data = socket.data;
  const lane = data.lane;
  const exchange: Exchange = { method: request.method, path: request.path, status: null, fault: null, at: Date.now() };
  lane.log.push(exchange);
  if (lane.offline) {
    exchange.fault = "offline";
    socket.terminate();
    return;
  }
  const drawn = lane.draw(request.method, request.path);
  const fault = drawn?.fault ?? null;
  exchange.fault = fault?.kind ?? null;
  const cut = () => {
    socket.terminate();
  };
  /** Waits for `promise` unless the connection or the lane goes first; true when it went. */
  const waitFor = async (promise: Promise<void>): Promise<boolean> => {
    const outcome = await Promise.race([
      promise.then(() => "done" as const),
      data.gone.then(() => "gone" as const),
      lane.wentOffline().then(() => "gone" as const),
    ]);
    return outcome === "gone";
  };

  if (fault?.kind === "delay" && (await waitFor(Bun.sleep(fault.ms)))) return cut();
  if (fault?.kind === "hold" && fault.at === "request" && drawn?.injection) {
    if (await waitFor(drawn.injection.whenReleased())) return cut();
  }
  if (fault?.kind === "reset") return cut();
  if (fault?.kind === "status") {
    exchange.status = fault.status;
    const body = new TextEncoder().encode(JSON.stringify({ error: `injected ${fault.status} (e2e fault proxy)` }));
    const headers: Array<[string, string]> = [["content-type", "application/json"], ...lane.cors()];
    if (fault.retryAfterSeconds !== undefined) headers.push(["retry-after", String(fault.retryAfterSeconds)]);
    await respond(socket, request, fault.status, "", headers, body);
    return;
  }

  const upstreamHeaders = new Headers();
  for (const [key, value] of request.headers) {
    if (!HOP_BY_HOP.has(key.toLowerCase())) upstreamHeaders.append(key, value);
  }
  upstreamHeaders.set("accept-encoding", "identity");
  let response: Response;
  let body: Uint8Array;
  try {
    response = await fetch(new URL(request.path, lane.upstreamUrl), {
      method: request.method,
      headers: upstreamHeaders,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      redirect: "manual",
    });
    body = new Uint8Array(await response.arrayBuffer());
  } catch {
    // The server itself is unreachable: the app sees what a gateway says.
    exchange.status = 502;
    await respond(
      socket,
      request,
      502,
      "Bad Gateway",
      [["content-type", "text/plain"], ...lane.cors()],
      new TextEncoder().encode("upstream unreachable"),
    );
    return;
  }
  lane.rememberCors(response.headers);

  if (fault?.kind === "hold" && fault.at !== "request" && drawn?.injection) {
    if (await waitFor(drawn.injection.whenReleased())) return cut();
  }
  if (fault?.kind === "lose-response") return cut();

  const headers: Array<[string, string]> = [];
  response.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key.toLowerCase())) headers.push([key, value]);
  });
  if (request.method === "HEAD") {
    const length = response.headers.get("content-length");
    if (length !== null) headers.push(["content-length", length]);
  }
  exchange.status = response.status;
  if (fault?.kind === "truncate") {
    const keep = Math.floor(body.byteLength * (fault.keep ?? 0.5));
    exchange.status = null;
    await respond(socket, request, response.status, response.statusText, headers, body, keep);
    socket.end();
    return;
  }
  await respond(socket, request, response.status, response.statusText, headers, body);
}

const REASONS: Record<number, string> = {
  200: "OK",
  201: "Created",
  204: "No Content",
  207: "Multi-Status",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  412: "Precondition Failed",
  413: "Payload Too Large",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
};

/**
 * Writes an answer with a `content-length` for the whole body; with
 * `sendBytes`, only that much of the body follows, as a cut answer does.
 */
async function respond(
  socket: Socket<SocketData>,
  request: ParsedRequest,
  status: number,
  statusText: string,
  headers: Array<[string, string]>,
  body: Uint8Array,
  sendBytes = body.byteLength,
): Promise<void> {
  const noBody = request.method === "HEAD" || status === 204 || status === 304 || (status >= 100 && status < 200);
  const lines = [`HTTP/1.1 ${status} ${statusText || REASONS[status] || "Status"}`];
  for (const [key, value] of headers) lines.push(`${key}: ${value}`);
  if (!noBody) lines.push(`content-length: ${body.byteLength}`);
  lines.push("connection: keep-alive", "", "");
  await socket.data.outbox.send(Buffer.from(lines.join("\r\n"), "latin1"));
  if (!noBody && sendBytes > 0) await socket.data.outbox.send(body.subarray(0, sendBytes));
}

/** Turns an upgrade request into a byte tunnel to the server, as the request came. */
async function tunnel(socket: Socket<SocketData>, request: ParsedRequest): Promise<void> {
  const data = socket.data;
  const lane = data.lane;
  const exchange: Exchange = { method: request.method, path: request.path, status: null, fault: null, at: Date.now() };
  lane.log.push(exchange);
  const drawn = lane.draw(request.method, request.path);
  if (lane.offline || drawn?.fault.kind === "reset") {
    exchange.fault = lane.offline ? "offline" : "reset";
    socket.terminate();
    return;
  }
  const upstream = lane.upstreamUrl;
  const pending = data.buffer;
  data.buffer = Buffer.alloc(0);
  let server: Socket<SocketData>;
  try {
    server = await Bun.connect<SocketData>({
      hostname: upstream.hostname,
      port: Number(upstream.port),
      socket: {
        open(peer) {
          peer.data = newSocketData(lane, peer);
        },
        data(peer, chunk) {
          const client = peer.data.peer;
          if (client) void client.data.outbox.send(new Uint8Array(chunk));
        },
        drain(peer) {
          peer.data.outbox.flush();
        },
        close(peer) {
          closed(peer);
          lane.onClose(peer);
        },
        error(peer) {
          closed(peer);
          lane.onClose(peer);
        },
      },
    });
  } catch {
    socket.terminate();
    return;
  }
  if (data.closed) {
    server.terminate();
    return;
  }
  exchange.status = 101;
  lane.track(server);
  server.data.peer = socket;
  data.peer = server;
  await server.data.outbox.send(request.rawHead);
  if (pending.length > 0) await server.data.outbox.send(new Uint8Array(pending));
}

function matches(match: RequestMatch, method: string, path: string): boolean {
  if (match.method && match.method !== method) return false;
  if (match.path && !match.path.test(path)) return false;
  return true;
}

/**
 * An injected status is the server's answer to the app's own request. The
 * webview asks a preflight (`OPTIONS`) first, unless it remembers the last one;
 * a status there would never reach the app, which sees a broken network. An
 * injection that names the method means what it says.
 */
function applies(injection: Injection, method: string, path: string): boolean {
  if (injection.fault.kind === "status" && method === "OPTIONS" && injection.match.method !== "OPTIONS") return false;
  return matches(injection.match, method, path);
}

function describeMatch(match: RequestMatch): string {
  return `${match.method ?? "any request"}${match.path ? ` ${match.path}` : ""}`;
}

/** mulberry32: small, fast and the same everywhere for a seed. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
