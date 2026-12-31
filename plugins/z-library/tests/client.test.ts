import { expect, test } from "bun:test";
import type { PluginContext } from "@read-aware/plugin-types";
import { ZlibClient, ZlibError, errorCode } from "../src/client";
import type { ZlibBook } from "../src/zlibrary";

const SEED = "804B4F81233BAE78349248C9A7849DF86F4A6A04";
const SOLVED = "804B4F81233BAE78349248C9A7849DF86F4A6A0412765";
const CHALLENGE = `<html><head><title>Checking your browser ...</title><script>
const a0_0x2a54=['${SEED}','c_token=','array'];
</script></head><body>Checking your browser ...</body></html>`;

const SEARCH_HTML = `<html><body>
<z-bookcard id="26610712" isbn="9787229042066" href="/book/Ej8q7Dmrv9/three.html" download="/dl/TEST"
  deleted="0" publisher="重庆出版社" language="Chinese" year="2008" extension="epub"
  filesize="2.48 MB" rating="5.0" quality="5">
  <img data-src="https://s3proxy-alp2-covers.cdn-zlib.sk/covers100/three.jpg">
  <div slot="title">三体</div><div slot="author">刘慈欣</div>
</z-bookcard>
<a href="/s/?q=test&amp;page=2">next page</a>
</body></html>`;

const PROFILE_HTML = `<section class="navigation-element navigation-user-card-element logged">
<div class="user-card"><div class="user-card__name"><a href="/profile">AHpx</a></div></div></section>
<div class="caret-scroll__title"> 1/10 </div>
<div class="caret-scroll__desc"><span>Daily limit</span></div>`;

const EPUB_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]);
const COVER_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function headersRecord(init: RequestInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const headers = new Headers(init?.headers);
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

class FakeNetwork {
  requests: Array<{ url: string; method: string; headers: Record<string, string>; body: string | null }> = [];
  home = 0;
  invalidLogin = false;
  downloadHeaders: [string, string][] = [
    ["content-type", "application/epub+zip"],
    ["content-disposition", `attachment; filename="three.epub"`],
    ["content-length", String(EPUB_BYTES.length)],
  ];
  streamBytes: Uint8Array = EPUB_BYTES;
  streamOffset = 0;
  streams = new Map<string, { offset: number; closed: boolean }>();
  streamCounter = 0;

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = headersRecord(init);
    const body = typeof init?.body === "string" ? init.body : null;
    this.requests.push({ url, method, headers, body });
    const parsed = new URL(url);
    const path = parsed.pathname;
    const cookie = headers.cookie ?? "";
    if (method === "GET" && path === "/") {
      this.home++;
      if (!cookie.includes("__diamwall=")) {
        return new Response(null, {
          status: 307,
          headers: { location: "https://z-library.sk/", "set-cookie": "__diamwall=0xabc; Path=/; Max-Age=300" },
        });
      }
      if (!cookie.includes("c_token=")) {
        return new Response(CHALLENGE, { status: 503, headers: { "set-cookie": "bsrv=server1; path=/" } });
      }
      const responseHeaders = new Headers();
      responseHeaders.append("set-cookie", "__Host-dw_session_v2=v2.test; Max-Age=3600; Path=/; Secure; HttpOnly");
      responseHeaders.append("set-cookie", "siteLanguage=en; path=/");
      return new Response("<html>home</html>", { status: 200, headers: responseHeaders });
    }
    if (method === "POST" && path === "/login") {
      if (this.invalidLogin)
        return new Response(`<form><div class="form-error validation-error">Incorrect email or password</div></form>`, {
          status: 200,
        });
      const responseHeaders = new Headers({ location: "/" });
      responseHeaders.append("set-cookie", "remix_userkey=key123; path=/; HttpOnly");
      responseHeaders.append("set-cookie", "remix_userid=23209674; path=/");
      return new Response(null, { status: 302, headers: responseHeaders });
    }
    if (method === "GET" && path === "/profile") {
      if (!cookie.includes("remix_userkey=key123"))
        return new Response(null, { status: 302, headers: { location: "/login" } });
      return new Response(PROFILE_HTML, { status: 200 });
    }
    if (method === "GET" && path === "/s/") {
      if (!cookie.includes("c_token=")) return new Response(CHALLENGE, { status: 503 });
      if (!cookie.includes("remix_userkey=key123"))
        return new Response(null, { status: 302, headers: { location: "/login?redirectUrl=%2Fs%2F" } });
      return new Response(SEARCH_HTML, { status: 200 });
    }
    if (method === "GET" && path.startsWith("/covers")) {
      return new Response(COVER_BYTES, { status: 200, headers: { "content-type": "image/png" } });
    }
    return new Response("not found", { status: 404 });
  };

  openStream = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    this.requests.push({
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      headers: headersRecord(init),
      body: null,
    });
    const id = `stream-${++this.streamCounter}`;
    this.streams.set(id, { offset: 0, closed: false });
    this.streamOffset = 0;
    return {
      id,
      status: 200,
      statusText: "OK",
      url: "https://cdl.ncdn.ec/books-files/redirection?filename=three.epub",
      redirected: true,
      headers: this.downloadHeaders,
      expiresAt: Date.now() + 60_000,
    };
  };

  readStream = async (id: string, offset: number, maxBytes = 64 * 1024) => {
    const state = this.streams.get(id);
    if (!state) throw new Error("closed stream");
    if (offset !== state.offset) throw new Error(`bad offset ${offset} != ${state.offset}`);
    const size = Math.min(maxBytes, 4, this.streamBytes.length - offset);
    const bytes = this.streamBytes.slice(offset, offset + size);
    state.offset += size;
    return { offset, bytes: bytes.buffer, done: offset + size >= this.streamBytes.length };
  };

  closeStream = async (id: string) => {
    const state = this.streams.get(id);
    if (state) state.closed = true;
  };
}

class FakeStorage {
  map = new Map<string, unknown>();
  get<T>(key: string): T | null {
    return (this.map.has(key) ? this.map.get(key) : null) as T | null;
  }
  async set(key: string, value: unknown): Promise<void> {
    this.map.set(key, value);
  }
}

class FakeSecrets {
  map = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.map.get(key) ?? null;
  }
  async set(key: string, value: string): Promise<void> {
    this.map.set(key, value);
  }
  async remove(key: string): Promise<void> {
    this.map.delete(key);
  }
}

class FakeResources {
  files = new Map<string, number[]>();
  released: string[] = [];
  committed: string[] = [];
  counter = 0;
  async create(options: { name: string; mimeType?: string }) {
    const id = `resource-${++this.counter}`;
    this.files.set(id, []);
    return { id, name: options.name, mimeType: options.mimeType, size: 0, state: "writing" };
  }
  async append(id: string, offset: number, data: Uint8Array | ArrayBuffer) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const file = this.files.get(id)!;
    expect(offset).toBe(file.length);
    file.push(...bytes);
    return { id, name: "file", size: file.length, state: "writing" };
  }
  async commit(id: string) {
    this.committed.push(id);
    const file = this.files.get(id)!;
    return { id, name: "file", size: file.length, state: "sealed" };
  }
  async release(id: string) {
    this.released.push(id);
  }
}

function makeContext(network: FakeNetwork) {
  const storage = new FakeStorage();
  const secrets = new FakeSecrets();
  const resources = new FakeResources();
  const imported: string[] = [];
  const edited: Array<{ bookId: string; fields: Record<string, unknown> }> = [];
  const covers: Array<{ bookId: string; resourceId: string }> = [];
  const library = {
    queries: {
      books: {
        getMetadata: async (bookId: string) => ({
          bookId,
          fields: [],
          tags: [],
          rating: null,
          extractedVersion: 1,
        }),
      },
    },
    commands: {
      books: {
        importResource: async (id: string) => {
          imported.push(id);
          return { status: "imported", book: { id: "book-1", title: "三体", authors: [] } };
        },
        editFields: async (bookId: string, change: { fields?: Record<string, unknown> }) => {
          edited.push({ bookId, fields: change.fields ?? {} });
          return null;
        },
        chooseCover: async (bookId: string, resourceId: string) => {
          covers.push({ bookId, resourceId });
        },
      },
    },
  };
  const ctx = {
    services: { network, storage, secrets, resources },
    domains: { library },
  } as unknown as PluginContext;
  return { ctx, storage, secrets, resources, library, imported, edited, covers };
}

test("signs in through the DiamWall challenge and saves the account", async () => {
  const network = new FakeNetwork();
  const { ctx, secrets } = makeContext(network);
  const client = new ZlibClient(ctx);
  const state = await client.login("reader@example.com", "hunter2");
  expect(state).toMatchObject({
    loggedIn: true,
    name: "AHpx",
    email: "reader@example.com",
    dailyLimit: "1/10",
    site: "z-library.sk",
    error: null,
  });
  expect(await secrets.get("password")).toBe("hunter2");
  expect(await secrets.get("session_key")).toBe("key123");
  expect(await secrets.get("session_user")).toBe("23209674");
  // The proof-of-work token and DiamWall cookies were kept across requests.
  const solved = network.requests.find((request) => request.url.endsWith("/profile"));
  expect(solved?.headers.cookie).toContain(`c_token=${SOLVED}`);
  expect(solved?.headers.cookie).toContain("remix_userkey=key123");
  expect(solved?.headers.cookie).toContain("__Host-dw_session_v2=v2.test");
  const login = network.requests.find((request) => request.method === "POST");
  expect(login?.body).toContain("email=reader%40example.com");
  expect(login?.body).toContain("password=hunter2");
  expect(login?.body).toContain("site_mode=books");
  // A second account read reuses the cached session without another profile hit.
  const before = network.requests.length;
  expect((await client.describeAccount()).loggedIn).toBe(true);
  expect(network.requests.length).toBe(before);
});

test("reports a wrong password without leaving a session behind", async () => {
  const network = new FakeNetwork();
  network.invalidLogin = true;
  const { ctx, secrets } = makeContext(network);
  const client = new ZlibClient(ctx);
  const error = await client.login("reader@example.com", "wrong").catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ZlibError);
  expect(errorCode(error)).toBe("invalid-credentials");
  expect(await secrets.get("session_key")).toBeNull();
  const state = await client.describeAccount({ refresh: true });
  expect(state).toMatchObject({ loggedIn: false, error: "invalid-credentials" });
});

test("search parses cards, keeps filters and pages", async () => {
  const network = new FakeNetwork();
  const { ctx } = makeContext(network);
  const client = new ZlibClient(ctx);
  await client.login("reader@example.com", "hunter2");
  const page = await client.search({ query: "三体", extension: "EPUB", language: "chinese", order: "bestmatch" }, 1);
  expect(page.books).toHaveLength(1);
  expect(page.hasNext).toBe(true);
  expect(page.books[0]).toMatchObject({ title: "三体", author: "刘慈欣", download: "/dl/TEST", extension: "epub" });
  const request = network.requests.find((entry) => entry.url.includes("/s/"));
  expect(request?.url).toContain("q=%E4%B8%89%E4%BD%93");
  expect(request?.url).toContain("extensions%5B%5D=EPUB");
  expect(request?.url).toContain("languages%5B%5D=chinese");
  const filtered = await client.search({ query: "三体", extension: "PDF" }, 1);
  expect(filtered.books).toHaveLength(0);
});

test("downloads a streamed file, imports it and fills what the file lacks", async () => {
  const network = new FakeNetwork();
  const { ctx, resources, imported, edited, covers } = makeContext(network);
  const client = new ZlibClient(ctx);
  await client.login("reader@example.com", "hunter2");
  const book: ZlibBook = {
    id: "26610712",
    isbn: "9787229042066",
    href: "/book/Ej8q7Dmrv9/three.html",
    download: "/dl/TEST",
    publisher: "重庆出版社",
    language: "Chinese",
    year: "2008",
    extension: "epub",
    filesize: "2.48 MB",
    rating: "5.0",
    quality: "5",
    title: "三体",
    author: "刘慈欣",
    note: "",
    coverUrl: "https://s3proxy-alp2-covers.cdn-zlib.sk/covers100/three.jpg",
  };
  const progress: Array<[number, number | null]> = [];
  const outcome = await client.download(book, { onProgress: (received, total) => progress.push([received, total]) });
  expect(outcome).toMatchObject({ status: "imported", book: { id: "book-1", title: "三体" } });
  expect(imported).toHaveLength(1);
  expect(resources.files.get(imported[0]!)).toEqual([...EPUB_BYTES]);
  expect(resources.committed).toContain(imported[0]);
  expect(resources.released).toContain(imported[0]);
  expect(progress[progress.length - 1]).toEqual([EPUB_BYTES.length, EPUB_BYTES.length]);
  expect(edited).toEqual([
    {
      bookId: "book-1",
      fields: {
        authors: ["刘慈欣"],
        publisher: "重庆出版社",
        published: "2008",
        language: "zh",
        identifiers: [{ scheme: "isbn", value: "9787229042066" }],
      },
    },
  ]);
  expect(covers).toHaveLength(1);
  expect(covers[0]?.bookId).toBe("book-1");
  expect(resources.files.get(covers[0]!.resourceId)).toEqual([...COVER_BYTES]);
  expect(client.downloadedBookId(book)).toBe("book-1");
  const downloadRequest = network.requests.find((entry) => entry.url.endsWith("/dl/TEST"));
  expect(downloadRequest?.headers.cookie).toContain("remix_userkey=key123");
  expect(downloadRequest?.headers.cookie).toContain(`c_token=${SOLVED}`);
});

test("a download that lands on a login page signs in and retries", async () => {
  const network = new FakeNetwork();
  const { ctx, resources, secrets } = makeContext(network);
  const client = new ZlibClient(ctx);
  await client.login("reader@example.com", "hunter2");
  // Expire the session while keeping the saved password: the first download
  // meets a login page, the retry signs in again automatically.
  await secrets.remove("session_key");
  await secrets.remove("session_user");
  const stored = (ctx.services.storage as unknown as FakeStorage).get<Record<string, Record<string, string>>>(
    "cookies",
  );
  if (stored?.["z-library.sk"]) {
    delete stored["z-library.sk"].remix_userkey;
    delete stored["z-library.sk"].remix_userid;
    await (ctx.services.storage as unknown as FakeStorage).set("cookies", stored);
  }
  const fresh = new ZlibClient(ctx);
  let opens = 0;
  const originalOpen = network.openStream;
  network.openStream = async (input, init) => {
    opens++;
    if (opens === 1) {
      const id = `login-page-${opens}`;
      const bytes = new TextEncoder().encode('<html>Log In <input type="password"></html>');
      network.streams.set(id, { offset: 0, closed: false });
      network.streamBytes = bytes;
      return {
        id,
        status: 200,
        statusText: "OK",
        url: "https://z-library.sk/login",
        redirected: true,
        headers: [["content-type", "text/html; charset=UTF-8"]],
        expiresAt: Date.now() + 60_000,
      };
    }
    network.streamBytes = EPUB_BYTES;
    return originalOpen(input, init);
  };
  const book: ZlibBook = {
    id: "x",
    isbn: "",
    href: "",
    download: "/dl/TEST",
    publisher: "",
    language: "",
    year: "",
    extension: "epub",
    filesize: "",
    rating: "",
    quality: "",
    title: "Three Body",
    author: "",
    note: "",
    coverUrl: null,
  };
  // describeAccount through search is not called here; download's first
  // ensureAuthenticated sees the removed session and logs in again immediately.
  const outcome = await fresh.download(book);
  expect(outcome.status).toBe("imported");
  expect(opens).toBeGreaterThanOrEqual(1);
  expect(resources.files.size).toBeGreaterThan(0);
});

test("logout clears the session and the saved password", async () => {
  const network = new FakeNetwork();
  const { ctx, secrets } = makeContext(network);
  const client = new ZlibClient(ctx);
  await client.login("reader@example.com", "hunter2");
  await client.logout();
  expect(await secrets.get("session_key")).toBeNull();
  expect(await secrets.get("password")).toBeNull();
  const state = await client.describeAccount();
  expect(state).toMatchObject({ loggedIn: false, error: null });
});
