/**
 * An in-memory WebDAV server: the part of RFC 4918 a sync client uses
 * (GET, PUT with If-None-Match, DELETE, MKCOL, PROPFIND at depth 0 and 1),
 * behind Basic authentication. Two app instances syncing through it are two
 * devices sharing a folder on the reader's own server.
 */

const COLLECTION = Symbol("collection");
type Entry = Uint8Array | typeof COLLECTION;

export class FakeWebdav {
  /** Every stored path (decoded, no trailing slash; "" is the root) and its content. */
  private readonly entries = new Map<string, Entry>([["", COLLECTION]]);
  readonly methods: string[] = [];
  /** While set, every request is answered 503, as by a server that is down. */
  unavailable = false;
  /** Requests wait on this while the server is held (see `hold`). */
  private held: Promise<void> | null = null;

  private constructor(
    private readonly server: ReturnType<typeof Bun.serve>,
    private readonly username: string,
    private authorization: string,
  ) {}

  static start(username: string, password: string): FakeWebdav {
    let dav: FakeWebdav | undefined;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      // A held request (see `hold`) is silent until released; Bun's default
      // 10-second idle cut must not end it first.
      idleTimeout: 60,
      fetch: (request) => (dav ? dav.handle(request) : new Response("Starting", { status: 503 })),
    });
    dav = new FakeWebdav(server, username, basic(username, password));
    return dav;
  }

  /**
   * Holds every request until the returned release is called, as a slow
   * server would: a sync started meanwhile keeps running instead of failing,
   * for as long as the test needs to watch it. Keep a hold well under the
   * client's 30-second request timeout.
   */
  hold(): () => void {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.held = held;
    return () => {
      if (this.held === held) this.held = null;
      release();
    };
  }

  /** Accepts only `password` from now on, as after the reader changes it on the server. */
  changePassword(password: string): void {
    this.authorization = basic(this.username, password);
  }

  /** The server URL a client is configured with. */
  get url(): string {
    return `http://127.0.0.1:${this.server.port}/dav`;
  }

  /** Stored files (not collections) under `prefix`, by path. */
  files(prefix = ""): Map<string, Uint8Array> {
    const files = new Map<string, Uint8Array>();
    for (const [path, entry] of this.entries) {
      if (entry !== COLLECTION && path.startsWith(prefix)) files.set(path, entry);
    }
    return files;
  }

  async stop(): Promise<void> {
    await this.server.stop(true);
  }

  private async handle(request: Request): Promise<Response> {
    this.methods.push(request.method);
    if (this.held) await this.held;
    if (this.unavailable) return status(503);
    if (request.headers.get("authorization") !== this.authorization) {
      return new Response("Unauthorized", { status: 401, headers: { "www-authenticate": 'Basic realm="dav"' } });
    }
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/dav")) return new Response("Not found", { status: 404 });
    const path = normalize(url.pathname.slice("/dav".length));
    switch (request.method) {
      case "GET": {
        const entry = this.entries.get(path);
        if (entry === undefined) return status(404);
        if (entry === COLLECTION) return status(405);
        return new Response(entry, { headers: { "content-type": "application/octet-stream" } });
      }
      case "PUT": {
        if (this.entries.get(parent(path)) !== COLLECTION) return status(409);
        const existing = this.entries.get(path);
        if (existing === COLLECTION) return status(405);
        if (existing !== undefined && request.headers.get("if-none-match") === "*") return status(412);
        this.entries.set(path, new Uint8Array(await request.arrayBuffer()));
        return status(existing === undefined ? 201 : 204);
      }
      case "DELETE": {
        if (!this.entries.has(path) || path === "") return status(404);
        for (const key of [...this.entries.keys()]) {
          if (key === path || key.startsWith(`${path}/`)) this.entries.delete(key);
        }
        return status(204);
      }
      case "MKCOL": {
        if (this.entries.has(path)) return status(405);
        if (this.entries.get(parent(path)) !== COLLECTION) return status(409);
        this.entries.set(path, COLLECTION);
        return status(201);
      }
      case "PROPFIND": {
        const entry = this.entries.get(path);
        if (entry === undefined) return status(404);
        const depth = request.headers.get("depth") ?? "infinity";
        const listed = [path];
        if (entry === COLLECTION && depth !== "0") {
          for (const key of this.entries.keys()) if (key !== path && parent(key) === path) listed.push(key);
        }
        const responses = listed.map((key) => {
          const collection = this.entries.get(key) === COLLECTION;
          const href = `/dav${key.split("/").map(encodeURIComponent).join("/")}${collection ? "/" : ""}`;
          return `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype>${collection ? "<d:collection/>" : ""}</d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
        });
        return new Response(
          `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${responses.join("")}</d:multistatus>`,
          {
            status: 207,
            headers: { "content-type": "application/xml; charset=utf-8" },
          },
        );
      }
      default:
        return status(405);
    }
  }
}

function basic(username: string, password: string): string {
  return `Basic ${btoa(`${username}:${password}`)}`;
}

function status(code: number): Response {
  return new Response(null, { status: code });
}

/** "/a/b%20c/" → "/a/b c"; the root is "". */
function normalize(pathname: string): string {
  const decoded = pathname
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => decodeURIComponent(segment));
  return decoded.length ? `/${decoded.join("/")}` : "";
}

function parent(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}
