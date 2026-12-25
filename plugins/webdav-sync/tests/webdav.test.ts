import { describe, expect, test } from "bun:test";
import type { SealedEventWire } from "@read-aware/plugin-types";
import { basicAuth, createWebdavClient, type WebdavClient } from "../src/client";
import { encodeKeySegment, parseBatchName, parsePartName } from "../src/layout";
import {
  DEFAULT_BASE_PATH,
  readWebdavSettings,
  WebdavNotConfiguredError,
  webdavEndpointId,
  webdavRootUrl,
} from "../src/settings";
import { createWebdavTransportSession } from "../src/transport";
import { fakeWebdavServer, type FakeWebdav } from "./fake-webdav";

const BASE = "https://dav.test/base";

function clientFor(server: FakeWebdav, base = BASE): WebdavClient {
  return createWebdavClient({
    baseUrl: base,
    username: "reader",
    password: "s3cret",
    fetchFn: server.fetchFn,
    timeoutMs: 1_000,
  });
}

function sessionFor(server: FakeWebdav) {
  return createWebdavTransportSession({
    client: clientFor(server),
    endpointId: "reader@dav.test/base",
  });
}

/** A session whose connection dies in the middle of every PUT; the server keeps
 *  what arrived. */
function tearing(server: FakeWebdav) {
  return createWebdavTransportSession({
    client: createWebdavClient({
      baseUrl: BASE,
      username: "reader",
      password: "s3cret",
      fetchFn: async (url, init = {}) => {
        if (init.method === "PUT" && init.body instanceof Uint8Array) {
          const body = init.body;
          await server.fetchFn(url, { ...init, body: body.slice(0, body.length / 2) });
          throw new TypeError("network connection lost mid-upload");
        }
        return server.fetchFn(url, init);
      },
      timeoutMs: 1_000,
    }),
    endpointId: "reader@dav.test/base",
  });
}

const sealed = (id: string, deviceId = "dev-a"): SealedEventWire => ({
  id,
  hlc: { wallMs: 1, counter: 0, deviceId },
  v: 1,
  nonce: "bm9uY2U=",
  ciphertext: "Y2lwaGVy",
});

const bytes = (text: string) => new TextEncoder().encode(text);

test("closing a session aborts concurrent requests and rejects new work without network", async () => {
  const signals: AbortSignal[] = [];
  const client = createWebdavClient({
    baseUrl: BASE,
    username: "reader",
    password: "secret",
    fetchFn: async (_, init) => {
      const signal = init!.signal!;
      signals.push(signal);
      return new Promise<Response>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
    },
  });
  const session = createWebdavTransportSession({ client, endpointId: "test" });
  const first = session.getMeta("one"),
    second = session.getMeta("two");
  const failures = Promise.all([first, second].map((pending) => pending.catch((error) => error.code)));
  await session.close();
  await session.close();
  expect(await failures).toEqual(["plugin/unavailable", "plugin/unavailable"]);
  expect(signals).toHaveLength(2);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(signals.every((signal) => signal.reason.code === "plugin/cancelled")).toBe(true);
  await expect(session.probe()).rejects.toMatchObject({ code: "plugin/unavailable" });
  await expect(session.putMetaIfAbsent("new", bytes("data"))).rejects.toMatchObject({ code: "plugin/unavailable" });
  expect(signals).toHaveLength(2);
});

test("close drains an abort-ignoring request and rejects its late response", async () => {
  let finish!: (response: Response) => void;
  const client = createWebdavClient({
    baseUrl: BASE,
    username: "reader",
    password: "secret",
    fetchFn: () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  });
  const result = client.get(["one"]).catch((error) => error.code);
  let drained = false;
  const closing = client.close().then(() => {
    drained = true;
  });
  await Promise.resolve();
  expect(drained).toBe(false);
  finish(new Response("late"));
  await closing;
  expect(await result).toBe("plugin/unavailable");
  expect(drained).toBe(true);
});

test("host revocation remains cancellation before the provider receives close", async () => {
  const cancelled = Object.assign(new Error("Host stopped"), { code: "plugin/cancelled" });
  const client = createWebdavClient({
    baseUrl: BASE,
    username: "reader",
    password: "secret",
    fetchFn: async () => {
      throw cancelled;
    },
  });
  await expect(client.get(["one"])).rejects.toBe(cancelled);
  await client.close();
});

describe("settings", () => {
  test("normalizes url + folder into a stable endpoint identity", () => {
    const settings = readWebdavSettings({
      serverUrl: "https://DAV.Example.com:8443/remote.php/dav/files/anna/",
      username: "anna",
      basePath: " books/ReadAware ",
    });
    expect(webdavRootUrl(settings)).toBe("https://dav.example.com:8443/remote.php/dav/files/anna/books/ReadAware");
    expect(webdavEndpointId(settings)).toBe("anna@dav.example.com:8443/remote.php/dav/files/anna/books/ReadAware");
  });

  test("falls back to the default folder and requires a valid url", () => {
    const settings = readWebdavSettings({ serverUrl: "https://dav.test", username: "u" });
    expect(settings.basePath).toBe(DEFAULT_BASE_PATH);
    expect(() => readWebdavSettings(null)).toThrow(WebdavNotConfiguredError);
    expect(() => readWebdavSettings({ serverUrl: "not a url" })).toThrow(WebdavNotConfiguredError);
    expect(() => readWebdavSettings({ serverUrl: "ftp://dav.test" })).toThrow(WebdavNotConfiguredError);
  });

  test("password rotation and scheme upgrades keep the same mailbox identity", () => {
    const http = readWebdavSettings({ serverUrl: "http://dav.test/d", username: "u" });
    const https = readWebdavSettings({ serverUrl: "https://dav.test/d", username: "u" });
    expect(webdavEndpointId(http)).toBe(webdavEndpointId(https));
  });
});

describe("layout", () => {
  test("keys become filesystem-safe filenames", () => {
    expect(encodeKeySegment("bookfile:abc-123")).toBe("bookfile%3Aabc-123");
  });

  test("batch and part names parse strictly", () => {
    expect(parseBatchName("0.json")).toBe(0);
    expect(parseBatchName("41.json")).toBe(41);
    expect(parseBatchName("01.json")).toBeNull();
    expect(parseBatchName(".DS_Store")).toBeNull();
    expect(parsePartName("7")).toBe(7);
    expect(parsePartName("7.tmp")).toBeNull();
  });
});

describe("client", () => {
  test("basic auth survives non-latin1 credentials", () => {
    expect(basicAuth("读者", "口令")).toStartWith("Basic ");
  });

  test("percent-encodes segments onto the wire and decodes listings back", async () => {
    const server = fakeWebdavServer();
    const client = clientFor(server);
    await client.ensureCollections(["blobs"]);
    await client.put(["blobs", "bookfile%3Aabc"], bytes("sealed"));
    expect(server.files.has("base/blobs/bookfile%3Aabc")).toBe(true);
    const children = await client.listChildren(["blobs"]);
    expect(children).toEqual([{ name: "bookfile%3Aabc", collection: false }]);
  });

  test("maps meaningful statuses to stable sync codes", async () => {
    const server = fakeWebdavServer();
    const client = clientFor(server);
    server.failWith = 401;
    await expect(client.get(["x"])).rejects.toMatchObject({ code: "sync/unauthorized" });
    server.failWith = 507;
    await expect(client.put(["x"], bytes("b"))).rejects.toMatchObject({ code: "sync/quota" });
    server.failWith = 503;
    await expect(client.listChildren([])).rejects.toMatchObject({ code: "sync/server" });
  });

  test("the host refusing a request for its own limits surfaces as rate limiting, not a dead server", async () => {
    for (const code of ["plugin/network-rate-limited", "plugin/network-busy"]) {
      const client = createWebdavClient({
        baseUrl: BASE,
        username: "u",
        password: "p",
        fetchFn: () => Promise.reject(Object.assign(new Error("budget exceeded"), { code })),
        timeoutMs: 100,
      });
      await expect(client.get(["x"])).rejects.toMatchObject({ code: "sync/rate-limited" });
    }
  });

  test("a dead server surfaces as a coded network failure", async () => {
    const client = createWebdavClient({
      baseUrl: BASE,
      username: "u",
      password: "p",
      fetchFn: () => Promise.reject(new TypeError("connection refused")),
      timeoutMs: 100,
    });
    await expect(client.get(["x"])).rejects.toMatchObject({ code: "sync/network" });
  });
});

describe("transport session", () => {
  test("meta objects are create-only, first writer wins", async () => {
    const server = fakeWebdavServer();
    const session = sessionFor(server);
    expect(await session.getMeta("keys")).toBeNull();
    expect(await session.putMetaIfAbsent("keys", bytes("first"))).toBe("stored");
    expect(await session.putMetaIfAbsent("keys", bytes("second"))).toBe("exists");
    expect(new TextDecoder().decode((await session.getMeta("keys"))!)).toBe("first");
  });

  test("first-writer-wins survives a server that ignores If-None-Match", async () => {
    const server = fakeWebdavServer();
    server.ignoreIfNoneMatch = true;
    const session = sessionFor(server);
    expect(await session.putMetaIfAbsent("keys", bytes("first"))).toBe("stored");
    expect(await session.putMetaIfAbsent("keys", bytes("second"))).toBe("exists");
    expect(new TextDecoder().decode((await session.getMeta("keys"))!)).toBe("first");
    // Neither the winner's copy nor the loser's is left aside.
    expect([...server.files.keys()]).toEqual(["base/meta/keys"]);
  });

  test("two devices setting up one empty folder at once both learn whose key stands", async () => {
    const server = fakeWebdavServer();
    server.ignoreIfNoneMatch = true;
    const outcomes = await Promise.all(
      ["first", "second"].map((key) => sessionFor(server).putMetaIfAbsent("keys", bytes(key))),
    );
    expect(outcomes.sort()).toEqual(["exists", "stored"]);
  });

  test("a key file whose upload dies half-way is not what the next device finds", async () => {
    const server = fakeWebdavServer();
    await expect(tearing(server).putMetaIfAbsent("keys", bytes("the folder's key"))).rejects.toThrow();
    const next = sessionFor(server);
    expect(await next.getMeta("keys")).toBeNull();
    expect(await next.putMetaIfAbsent("keys", bytes("another key"))).toBe("stored");
  });

  test("a server without MOVE still refuses a second key when it honours a create-only PUT", async () => {
    const server = fakeWebdavServer();
    server.noMove = true;
    const session = sessionFor(server);
    expect(await session.putMetaIfAbsent("keys", bytes("first"))).toBe("stored");
    expect(await session.putMetaIfAbsent("keys", bytes("second"))).toBe("exists");
    expect([...server.files.keys()]).toEqual(["base/meta/keys"]);
  });

  test("event batches round-trip and list densely per device", async () => {
    const server = fakeWebdavServer();
    const session = sessionFor(server);
    await session.putEventBatch("dev-a", 0, [sealed("e1"), sealed("e2")]);
    await session.putEventBatch("dev-a", 1, [sealed("e3")]);
    await session.putEventBatch("dev-b", 0, [sealed("e4", "dev-b")]);
    expect(await session.listEventBatches()).toEqual(
      expect.arrayContaining([
        { deviceId: "dev-a", count: 2 },
        { deviceId: "dev-b", count: 1 },
      ]),
    );
    expect((await session.getEventBatch("dev-a", 0))?.map((event) => event.id)).toEqual(["e1", "e2"]);
  });

  test("a stale push index fails instead of overwriting a batch", async () => {
    const server = fakeWebdavServer();
    const session = sessionFor(server);
    await session.putEventBatch("dev-a", 0, [sealed("e1")]);
    await expect(session.putEventBatch("dev-a", 0, [sealed("e2")])).rejects.toThrow(/stale push index/);
    expect((await session.getEventBatch("dev-a", 0))?.map((event) => event.id)).toEqual(["e1"]);
  });

  test("of two racing writers of one batch, exactly one lands and the other is told", async () => {
    const server = fakeWebdavServer();
    const session = sessionFor(server);
    await session.putEventBatch("dev-a", 0, [sealed("e0")]);
    const outcomes = await Promise.allSettled([
      session.putEventBatch("dev-a", 1, [sealed("e1")]),
      session.putEventBatch("dev-a", 1, [sealed("e2")]),
    ]);
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
    const landed = outcomes[0].status === "fulfilled" ? "e1" : "e2";
    expect((await session.getEventBatch("dev-a", 1))?.map((event) => event.id)).toEqual([landed]);
  });

  test("a listed batch that is missing or partly written reads as unreadable, not as empty", async () => {
    const server = fakeWebdavServer();
    const session = sessionFor(server);
    server.collections.add("base/events");
    server.collections.add("base/events/dev-a");
    // Listed by a server whose reads lag its listing, or deleted by hand.
    expect(await session.getEventBatch("dev-a", 0)).toBeNull();
    // An upload still in flight on a server without atomic PUT, or a torn
    // write from a device that died mid-upload.
    server.files.set("base/events/dev-a/1.json", bytes('[{"id":"e1"'));
    expect(await session.getEventBatch("dev-a", 1)).toBeNull();
    server.files.set("base/events/dev-a/2.json", new Uint8Array());
    expect(await session.getEventBatch("dev-a", 2)).toBeNull();
  });

  test("a whole batch file keeps only sealed envelopes, so foreign content never poisons the feed", async () => {
    const server = fakeWebdavServer();
    const session = sessionFor(server);
    server.collections.add("base/events");
    server.collections.add("base/events/dev-a");
    server.files.set("base/events/dev-a/0.json", bytes('[{"garbage":true}]'));
    expect(await session.getEventBatch("dev-a", 0)).toEqual([]);
    server.files.set("base/events/dev-a/1.json", bytes('{"not":"a batch"}'));
    expect(await session.getEventBatch("dev-a", 1)).toEqual([]);
    server.files.set("base/events/dev-a/2.json", bytes(JSON.stringify([sealed("e1"), { garbage: true }])));
    expect((await session.getEventBatch("dev-a", 2))?.map((event) => event.id)).toEqual(["e1"]);
  });

  test("a server failure while reading a batch is an error, never a verdict on the batch", async () => {
    const server = fakeWebdavServer();
    const session = sessionFor(server);
    await session.putEventBatch("dev-a", 0, [sealed("e1")]);
    server.failWith = 503;
    await expect(session.getEventBatch("dev-a", 0)).rejects.toMatchObject({ code: "sync/server" });
  });

  test("blobs round-trip whole and chunked, commit refuses missing parts", async () => {
    const server = fakeWebdavServer();
    const session = sessionFor(server);
    await session.putBlob("bookfile:whole", bytes("sealed-whole"));
    expect(new TextDecoder().decode((await session.getBlob("bookfile:whole"))!)).toBe("sealed-whole");
    expect(await session.getBlob("bookfile:absent")).toBeNull();

    await session.putBlobPart("bookfile:big", 0, 2, bytes("part-0"));
    await expect(session.commitBlob("bookfile:big", 2)).rejects.toThrow(/missing part 1/);
    await session.putBlobPart("bookfile:big", 1, 2, bytes("part-1"));
    await session.commitBlob("bookfile:big", 2);
    const head = (await session.getBlob("bookfile:big"))!;
    expect([...head]).toEqual([2, 0, 0, 0, 2]);
    expect(new TextDecoder().decode(await session.getBlobPart("bookfile:big", 1))).toBe("part-1");
  });

  test("commit clears leftover parts beyond the committed count", async () => {
    const server = fakeWebdavServer();
    const session = sessionFor(server);
    await session.putBlobPart("bookfile:big", 0, 1, bytes("part-0"));
    await session.putBlobPart("bookfile:big", 2, 3, bytes("stray"));
    await session.commitBlob("bookfile:big", 1);
    expect(server.files.has("base/blobs/bookfile%3Abig.parts/2")).toBe(false);
    expect(server.files.has("base/blobs/bookfile%3Abig.parts/0")).toBe(true);
  });

  test("an upload torn half-way never tears what another upload of the same key wrote", async () => {
    const server = fakeWebdavServer();
    const first = sessionFor(server);
    const other = tearing(server);
    await first.putBlobPart("userfont:same", 0, 2, bytes("part-0 from the first"));
    await expect(other.putBlobPart("userfont:same", 0, 2, bytes("part-0 from the other"))).rejects.toThrow();
    await expect(other.putBlob("cover:same", bytes("a cover from the other"))).rejects.toThrow();
    await first.putBlobPart("userfont:same", 1, 2, bytes("part-1"));
    await first.commitBlob("userfont:same", 2);
    await first.putBlob("cover:same", bytes("a cover from the first"));
    expect(new TextDecoder().decode(await first.getBlobPart("userfont:same", 0))).toBe("part-0 from the first");
    expect(new TextDecoder().decode((await first.getBlob("cover:same"))!)).toBe("a cover from the first");
    // Only the torn staged copies are left behind; every finished write moved.
    const staged = [...server.files.keys()].filter((path) => path.startsWith("base/staging/"));
    expect(staged).toHaveLength(2);
  });

  test("a server without MOVE still gets every object, written in place", async () => {
    const server = fakeWebdavServer();
    server.noMove = true;
    const session = sessionFor(server);
    await session.putBlob("cover:b1", bytes("cover"));
    await session.putBlobPart("bookfile:big", 0, 1, bytes("part-0"));
    await session.commitBlob("bookfile:big", 1);
    expect(new TextDecoder().decode((await session.getBlob("cover:b1"))!)).toBe("cover");
    expect(new TextDecoder().decode(await session.getBlobPart("bookfile:big", 0))).toBe("part-0");
    expect([...(await session.getBlob("bookfile:big"))!]).toEqual([2, 0, 0, 0, 1]);
    expect([...server.files.keys()].filter((path) => path.startsWith("base/staging/"))).toEqual([]);
    // Asked once: the later writes go straight to their place.
    expect(server.requests.filter((request) => request.method === "MOVE")).toHaveLength(1);
  });
});
