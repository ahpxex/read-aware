/**
 * Named faults and restarts between the engine and a real backend: the relay
 * in process (tests/helpers/sync-relay.ts) and the WebDAV plugin's feed
 * (tests/helpers/webdav-server.ts), each device the real engine over a store
 * written to the native contract (tests/helpers/sync-model-device.ts). Every
 * test breaks one exchange, or kills the app at one point, and then checks
 * that the next cycles converge without losing, duplicating or re-sending
 * anything. The random runs in sync-model.test.ts combine the same faults;
 * these pin the cases worth naming.
 */
import { describe, expect, test } from "bun:test";
import { ModelDevice } from "@tests/helpers/sync-model-device";
import { anotherDevice, type RealRelay, realRelay } from "@tests/helpers/sync-relay";
import { feedCursorPosition, journalStore, webdavFolder } from "@tests/helpers/webdav-server";
import { blobContentDigest } from "../sync-envelope";
import { createSyncEngine, type SyncRelayApi } from "./sync-engine";
import { testMasterKey } from "./sync-test-kit";

let wall = 1_700_000_000_000;
const clock = () => wall;

function engineOn(device: ModelDevice, relay: SyncRelayApi, options: { batchSize?: number } = {}) {
  return createSyncEngine({
    store: device.handle(),
    relay,
    masterKey: () => testMasterKey,
    observe: (stamps) => device.observe(stamps),
    batchSize: options.batchSize ?? 3,
    blobChunkBytes: 64,
    maxEventBytes: 700,
    checkpointPublish: { minEvents: 4, everyEvents: 4, retryMs: 0 },
    now: clock,
  });
}

const fileBytes = (length: number, seed = 1) => new Uint8Array(length).map((_, i) => (i * 13 + seed) % 256);

function importBook(device: ModelDevice, bookId: string, bytes: Uint8Array) {
  device.putBlob(`bookfile:${bookId}`, bytes);
  return device.commitLocal("book.imported", { bookId, format: "epub" });
}

function importFont(device: ModelDevice, fontId: string, bytes: Uint8Array) {
  const key = `userfont:${blobContentDigest(bytes)}`;
  device.putBlob(key, bytes);
  device.commitLocal("userFont.imported", { fontId, blobKey: key });
  return key;
}

const logIds = (device: ModelDevice) => [...device.log.keys()].sort();

function writeNotes(device: ModelDevice, count: number, from = 1) {
  for (let i = from; i < from + count; i += 1) {
    wall += 1;
    device.commitLocal("note.added", { text: `${device.deviceId} note ${i}` });
  }
}

/** Cycles on every device, in turn, until a round moves nothing. */
async function converge(pairs: Array<[ModelDevice, SyncRelayApi]>, rounds = 8) {
  for (let round = 0; round < rounds; round += 1) {
    let moved = 0;
    for (const [device, relay] of pairs) {
      const outcome = await engineOn(device, relay).syncOnce();
      moved += outcome.pushed + outcome.pulled + outcome.blobs + outcome.verified + outcome.backfilled;
    }
    if (moved === 0) return;
  }
  throw new Error(`still moving after ${rounds} rounds`);
}

/** Every device holds the same log, reflected once, nothing owed. */
async function expectConverged(devices: ModelDevice[]) {
  const ids = logIds(devices[0]);
  for (const device of devices) {
    expect(device.violations).toEqual([]);
    expect(logIds(device)).toEqual(ids);
    expect([...device.reflected.keys()].sort()).toEqual(ids);
    expect(device.stale).toBe(false);
    const counts = await device.handle().outboxCounts();
    expect(counts).toEqual({ events: 0, blobs: 0, unverifiedEvents: 0, unverifiedBlobs: 0 });
  }
}

/** Run `act` (once) when a request matching `when` is about to be sent. */
function onRequest(relay: RealRelay, when: (method: string, path: string) => boolean, act: () => unknown) {
  let done = false;
  relay.network.gate = async (route) => {
    if (!done && when(route.method, route.path)) {
      done = true;
      await act();
    }
    return null;
  };
}

const eventPosts = (relay: RealRelay) =>
  relay.network.exchanges({ method: "POST", path: "/v1/events" }).filter((x) => !x.path.includes("have"));

describe("relay: an exchange that goes wrong", () => {
  for (const kind of ["lose-response", "timeout"] as const) {
    test(`a push the relay committed but whose answer was lost (${kind}) is never sent again once settled`, async () => {
      const relay = await realRelay();
      const a = new ModelDevice("dev-a", clock);
      writeNotes(a, 2);
      relay.network.inject({ method: "POST", path: "/v1/events" }, { kind }, 1);
      // The cycle still pulls: its own events come back with their seqs.
      await expect(engineOn(a, relay).syncOnce()).rejects.toThrow();
      expect(relay.count()).toBe(2);
      expect(a.syncState(logIds(a)[0])).toBe("synced");
      await engineOn(a, relay).syncOnce();
      expect(eventPosts(relay)).toHaveLength(1);
      expect(relay.count()).toBe(2);
      await expectConverged([a]);
    });
  }

  test("a 5xx burst mid-backlog keeps the pages that landed; the next cycle resumes after them", async () => {
    const relay = await realRelay();
    const b = new ModelDevice("dev-b", clock);
    writeNotes(b, 7);
    await engineOn(b, await anotherDevice(relay)).syncOnce();
    const a = new ModelDevice("dev-a", clock);
    relay.network.inject(
      (route) => route.method === "GET" && route.url.searchParams.get("after") === "3",
      {
        kind: "status",
        status: 503,
      },
      3,
    );
    await expect(engineOn(a, relay).syncOnce()).rejects.toMatchObject({ status: 503 });
    expect(a.pullCursor).toBe(3);
    expect(a.log.size).toBe(3);
    relay.network.heal();
    await engineOn(a, relay).syncOnce();
    expect(a.log.size).toBe(7);
    await expectConverged([a, b]);
  });

  test("a truncated page merges nothing; the next cycle merges it once", async () => {
    const relay = await realRelay();
    const b = new ModelDevice("dev-b", clock);
    writeNotes(b, 4);
    await engineOn(b, await anotherDevice(relay)).syncOnce();
    const a = new ModelDevice("dev-a", clock);
    relay.network.inject({ method: "GET", path: "/v1/events" }, { kind: "truncate" }, 1);
    await expect(engineOn(a, relay).syncOnce()).rejects.toThrow();
    expect(a.log.size).toBe(0);
    expect(a.pullCursor).toBe(0);
    await engineOn(a, relay).syncOnce();
    await expectConverged([a, b]);
  });

  test("the relay's own rate limit stops the cycle with its Retry-After and keeps the queue", async () => {
    const relay = await realRelay();
    const a = new ModelDevice("dev-a", clock);
    writeNotes(a, 3);
    importBook(a, "book-1", fileBytes(150));
    relay.server.limitAccountRequests(2);
    const error = await engineOn(a, relay)
      .syncOnce()
      .then(() => null)
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ status: 429 });
    expect((error as { retryAfterMs: number | null }).retryAfterMs).toBeGreaterThan(0);
    expect((await a.handle().outboxCounts()).events).toBe(4);
    relay.server.advance(61_000);
    relay.server.limitAccountRequests(Number.POSITIVE_INFINITY);
    await converge([[a, relay]]);
    expect(relay.count()).toBe(4);
    await expectConverged([a]);
  });

  test("a session that ends mid-cycle (401) stops it before the next upload and keeps the queue", async () => {
    const relay = await realRelay();
    const a = new ModelDevice("dev-a", clock);
    importBook(a, "book-1", fileBytes(150));
    importBook(a, "book-2", fileBytes(150, 2));
    // The session expires while the first file's parts are on their way.
    onRequest(
      relay,
      (method, path) => method === "PUT" && path.includes("book-1"),
      () => relay.signOut(),
    );
    await expect(engineOn(a, relay).syncOnce()).rejects.toMatchObject({ status: 401 });
    const putsAfter401 = relay.network.log.filter((x) => x.method === "PUT" && x.outcome === 401);
    expect(putsAfter401).toHaveLength(1);
    expect(a.blobState("bookfile:book-1")).toBe("failed");
    expect(a.blobState("bookfile:book-2")).toBe("pending");
    await relay.signInAgain();
    relay.network.gate = null;
    await converge([[a, relay]]);
    expect(relay.count()).toBe(2);
    await expectConverged([a]);
  });

  test("the account's event ceiling refuses pushes until the plan grows; the pull still runs", async () => {
    const relay = await realRelay({ config: { maxAccountEvents: 3 } });
    const b = new ModelDevice("dev-b", clock);
    writeNotes(b, 2);
    await engineOn(b, await anotherDevice(relay)).syncOnce();
    const a = new ModelDevice("dev-a", clock);
    writeNotes(a, 3);
    const outcome = await engineOn(a, relay)
      .syncOnce()
      .catch((error: unknown) => error);
    expect(outcome).toMatchObject({ status: 413, relayCode: "relay/event-quota-exceeded" });
    expect(a.log.size).toBe(5);
    expect(relay.count()).toBe(2);
    await relay.setTier("sync");
    await converge([
      [a, relay],
      [b, await anotherDevice(relay)],
    ]);
    expect(relay.count()).toBe(5);
    await expectConverged([a, b]);
  });

  test("two devices' concurrent pushes answered in the opposite order converge with no gap", async () => {
    const relay = await realRelay();
    const relayB = await anotherDevice(relay);
    const a = new ModelDevice("dev-a", clock);
    const b = new ModelDevice("dev-b", clock);
    writeNotes(a, 3);
    writeNotes(b, 3, 10);
    // A sends its push first; the relay answers it only after B's whole cycle,
    // so B's later events take the lower seqs and A's pull must still see them.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding = false;
    relay.network.gate = async (route) => {
      if (!holding && route.method === "POST" && route.path === "/v1/events") {
        holding = true;
        await held;
      }
      return null;
    };
    const cycleA = engineOn(a, relay).syncOnce();
    for (let turn = 0; !holding && turn < 1_000; turn += 1) await Bun.sleep(0);
    expect(holding).toBe(true);
    expect(await engineOn(b, relayB).syncOnce()).toMatchObject({ pushed: 3 });
    release();
    expect(await cycleA).toMatchObject({ pushed: 3 });
    expect(a.log.size).toBe(6);
    relay.network.gate = null;
    await converge([
      [a, relay],
      [b, relayB],
    ]);
    expect(eventPosts(relay)).toHaveLength(1);
    expect(relay.count()).toBe(6);
    await expectConverged([a, b]);
  });
});

describe("relay: the app killed mid-operation, then restarted from what it stored", () => {
  test("after the push landed, before its acknowledgement was stored", async () => {
    const relay = await realRelay();
    const a = new ModelDevice("dev-a", clock);
    writeNotes(a, 3);
    // The next store call after the push is the acknowledgement.
    onRequest(
      relay,
      (method, path) => method === "POST" && path === "/v1/events",
      () => a.crashBeforeCall(0),
    );
    await expect(engineOn(a, relay).syncOnce()).rejects.toThrow("process");
    expect(relay.count()).toBe(3);
    expect(a.syncState(logIds(a)[0])).toBe("pending");
    // Restarted: the same ids go again and the relay answers with their seqs.
    await converge([[a, relay]]);
    expect(relay.count()).toBe(3);
    expect(a.pullCursor).toBe(3);
    await expectConverged([a]);
  });

  test("after a pulled page merged, before the cursor was stored", async () => {
    const relay = await realRelay();
    const b = new ModelDevice("dev-b", clock);
    writeNotes(b, 5);
    await engineOn(b, await anotherDevice(relay)).syncOnce();
    const a = new ModelDevice("dev-a", clock);
    // applyRemote is the next store call, setEventsCursor the one after.
    onRequest(
      relay,
      (method, path) => method === "GET" && path === "/v1/events",
      () => a.crashBeforeCall(1),
    );
    await expect(engineOn(a, relay).syncOnce()).rejects.toThrow("process");
    expect(a.log.size).toBe(3);
    expect(a.pullCursor).toBe(0);
    // The page comes again and merges once.
    await converge([[a, relay]]);
    expect(a.cursorHistory).toEqual([3, 5]);
    await expectConverged([a, b]);
  });

  test("between the parts of an upload: the restart sends only what the relay lacks", async () => {
    const relay = await realRelay();
    const a = new ModelDevice("dev-a", clock);
    importBook(a, "book-1", fileBytes(64 * 4));
    let parts = 0;
    relay.network.gate = async (route) => {
      if (route.method === "PUT" && route.url.searchParams.has("part")) {
        parts += 1;
        // After the third part lands the app dies reading the fourth.
        if (parts === 3) a.crashBeforeCall(0);
      }
      return null;
    };
    await expect(engineOn(a, relay).syncOnce()).rejects.toThrow("process");
    const sentBefore = parts;
    await converge([[a, relay]]);
    expect(parts - sentBefore).toBe(1);
    expect(a.blobState("bookfile:book-1")).toBe("synced");
    const b = new ModelDevice("dev-b", clock);
    const relayB = await anotherDevice(relay);
    await engineOn(b, relayB).syncOnce();
    expect(await engineOn(b, relayB).fetchBlob("bookfile:book-1")).toBe("fetched");
    expect(b.bytesOf("bookfile:book-1")).toEqual(fileBytes(64 * 4));
  });

  test("between the parts of a download: the restart fetches only the parts not yet staged", async () => {
    const relay = await realRelay();
    const a = new ModelDevice("dev-a", clock);
    importBook(a, "book-1", fileBytes(64 * 4, 3));
    await converge([[a, relay]]);
    const b = new ModelDevice("dev-b", clock);
    const relayB = await anotherDevice(relay);
    await engineOn(b, relayB).syncOnce();
    let fetched = 0;
    relayB.network.gate = async (route) => {
      if (route.method === "GET" && route.url.searchParams.has("part")) {
        fetched += 1;
        // Part 2 arrives; the app dies before staging it.
        if (fetched === 3) b.crashBeforeCall(0);
      }
      return null;
    };
    await expect(engineOn(b, relayB).fetchBlob("bookfile:book-1")).rejects.toThrow("process");
    expect(b.bytesOf("bookfile:book-1")).toBeNull();
    const before = fetched;
    expect(await engineOn(b, relayB).fetchBlob("bookfile:book-1")).toBe("fetched");
    expect(fetched - before).toBe(2);
    expect(b.bytesOf("bookfile:book-1")).toEqual(fileBytes(64 * 4, 3));
  });

  test("after a checkpoint was published, before the device noted it", async () => {
    const relay = await realRelay();
    const a = new ModelDevice("dev-a", clock);
    writeNotes(a, 5);
    await engineOn(a, relay).syncOnce();
    onRequest(
      relay,
      (method, path) => method === "PUT" && path === "/v1/snapshots",
      () => a.crashBeforeCall(0),
    );
    await expect(engineOn(a, relay).syncOnce()).rejects.toThrow("process");
    const published = await relay.latestSnapshot(1);
    expect(published?.frontierSeq).toBe(5);
    // Restarted: nothing to publish again, and a new device starts from it.
    await converge([[a, relay]]);
    expect(await relay.latestSnapshot(1)).toEqual(published);
    const c = new ModelDevice("dev-c", clock);
    const outcome = await engineOn(c, await anotherDevice(relay)).syncOnce();
    expect(outcome.bootstrapped).toBe(true);
    await expectConverged([a, c]);
  });

  test("after the bootstrap restore, during the backfill", async () => {
    const relay = await realRelay();
    const a = new ModelDevice("dev-a", clock);
    writeNotes(a, 8);
    await converge([[a, relay]]);
    expect((await relay.latestSnapshot(1))?.frontierSeq).toBe(8);
    const c = new ModelDevice("dev-c", clock);
    const relayC = await anotherDevice(relay);
    let pages = 0;
    relayC.network.gate = async (route) => {
      if (route.method === "GET" && route.path === "/v1/events") {
        pages += 1;
        // The second backfill page arrives; the app dies before storing it.
        if (pages === 3) c.crashBeforeCall(0);
      }
      return null;
    };
    await expect(engineOn(c, relayC).syncOnce()).rejects.toThrow("process");
    expect(c.backfillOpen).toBe(true);
    relayC.network.gate = null;
    await converge([[c, relayC]]);
    expect(c.backfillOpen).toBe(false);
    await expectConverged([a, c]);
  });
});

describe("WebDAV: what a real server and network do", () => {
  test("a batch torn halfway by a dying connection is never read as empty; its events still arrive", async () => {
    const folder = webdavFolder();
    const a = new ModelDevice("dev-a", clock, feedCursorPosition);
    const b = new ModelDevice("dev-b", clock, feedCursorPosition);
    writeNotes(a, 2);
    folder.network.inject("PUT /events/", { kind: "torn-put" }, 1);
    await expect(engineOn(a, folder.device("dev-a")).syncOnce()).rejects.toThrow();
    await converge([
      [a, folder.device("dev-a")],
      [b, folder.device("dev-b")],
    ]);
    expect(logIds(b)).toEqual(logIds(a));
    await expectConverged([a, b]);
  });

  test("a batch whose answer was lost is sent again as the next batch, and merges once", async () => {
    const folder = webdavFolder();
    const a = new ModelDevice("dev-a", clock, feedCursorPosition);
    const b = new ModelDevice("dev-b", clock, feedCursorPosition);
    writeNotes(a, 2);
    folder.network.inject("PUT /events/", { kind: "lose-response" }, 1);
    await expect(engineOn(a, folder.device("dev-a")).syncOnce()).rejects.toThrow();
    await converge([
      [a, folder.device("dev-a")],
      [b, folder.device("dev-b")],
    ]);
    const batches = [...folder.server.files.keys()].filter((path) => path.includes("events/dev-a/"));
    expect(batches).toHaveLength(2);
    await expectConverged([a, b]);
  });

  test("423 Locked and 5xx bursts leave everything queued, and it all lands after", async () => {
    const folder = webdavFolder();
    const a = new ModelDevice("dev-a", clock, feedCursorPosition);
    const b = new ModelDevice("dev-b", clock, feedCursorPosition);
    writeNotes(a, 3);
    importBook(a, "book-1", fileBytes(150));
    folder.network.inject("PUT /", { kind: "status", status: 423 }, 2);
    folder.network.inject("PROPFIND /", { kind: "status", status: 503 }, 2);
    await engineOn(a, folder.device("dev-a"))
      .syncOnce()
      .catch(() => "failed as expected");
    await converge([
      [a, folder.device("dev-a")],
      [b, folder.device("dev-b")],
    ]);
    expect(a.blobState("bookfile:book-1")).toBe("synced");
    await expectConverged([a, b]);
  });

  test("a listed batch whose read still 404s is read again later, not skipped", async () => {
    const folder = webdavFolder();
    const a = new ModelDevice("dev-a", clock, feedCursorPosition);
    const b = new ModelDevice("dev-b", clock, feedCursorPosition);
    writeNotes(a, 2);
    await engineOn(a, folder.device("dev-a")).syncOnce();
    folder.network.inject("GET /events/dev-a/", { kind: "absent" }, 1);
    const journal = journalStore();
    await engineOn(b, folder.device("dev-b", journal)).syncOnce();
    expect(b.log.size).toBe(0);
    await engineOn(b, folder.device("dev-b", journal)).syncOnce();
    expect(logIds(b)).toEqual(logIds(a));
  });

  test("two devices writing at once never overwrite each other", async () => {
    const folder = webdavFolder();
    const devices = ["dev-a", "dev-b", "dev-c"].map((id) => new ModelDevice(id, clock, feedCursorPosition));
    for (const device of devices) writeNotes(device, 4);
    await Promise.all(devices.map((device) => engineOn(device, folder.device(device.deviceId)).syncOnce()));
    await converge(devices.map((device) => [device, folder.device(device.deviceId)] as [ModelDevice, SyncRelayApi]));
    expect(devices[0].log.size).toBe(12);
    await expectConverged(devices);
  });
});

describe("WebDAV: a server out of space", () => {
  /** A full disk refuses every file written outside the event batches. */
  const fileWrites = (route: { method: string; path: string }) =>
    route.method === "PUT" && !route.path.includes("/events/");

  test("takes the refused file once it has room again, without being told", async () => {
    const folder = webdavFolder();
    const a = new ModelDevice("dev-a", clock, feedCursorPosition);
    const b = new ModelDevice("dev-b", clock, feedCursorPosition);
    const fontKey = importFont(a, "font-1", fileBytes(90));
    importBook(a, "book-1", fileBytes(200, 2));
    // The disk is full: every upload into the blobs tree answers 507.
    folder.network.inject(fileWrites, { kind: "status", status: 507 }, 1_000);
    const engine = engineOn(a, folder.device("dev-a"));
    const outcome = await engine.syncOnce();
    expect(outcome.uploadErrorCode).toBe("sync/quota");
    expect(a.blobState(fontKey)).toBe("rejected");
    // The user frees space. The app keeps running: it does not ask at once.
    folder.network.heal();
    expect((await engine.syncOnce()).uploadErrorCode).toBe("sync/quota");
    wall += 31 * 60_000;
    // The smallest refused file asks first; once it lands the rest follow.
    const recovered = await engine.syncOnce();
    expect(recovered.uploadErrorCode).toBeUndefined();
    expect(a.blobState(fontKey)).toBe("synced");
    expect(a.blobState("bookfile:book-1")).toBe("pending");
    expect((await engine.syncOnce()).uploadErrorCode).toBeUndefined();
    expect(a.blobState("bookfile:book-1")).toBe("synced");
    // The book's import waited for its file, and now reaches the other device.
    await engine.syncOnce();
    const reader = engineOn(b, folder.device("dev-b"));
    await reader.syncOnce();
    expect(logIds(b)).toEqual(logIds(a));
    expect(await reader.fetchBlob("bookfile:book-1")).toBe("fetched");
    expect(b.bytesOf("bookfile:book-1")).toEqual(fileBytes(200, 2));
    expect(await reader.fetchBlob(fontKey)).toBe("fetched");
  });

  test("the cycle whose probe lands does not still report the server full", async () => {
    const folder = webdavFolder();
    const a = new ModelDevice("dev-a", clock, feedCursorPosition);
    importBook(a, "book-1", fileBytes(300, 1));
    importBook(a, "book-2", fileBytes(100, 2));
    folder.network.inject(fileWrites, { kind: "status", status: 507 }, 1_000);
    const engine = engineOn(a, folder.device("dev-a"));
    expect((await engine.syncOnce()).uploadErrorCode).toBe("sync/quota");
    folder.network.heal();
    wall += 31 * 60_000;
    const probed = await engine.syncOnce();
    expect(probed).toMatchObject({ blobs: 1, uploadErrorCode: undefined });
    expect(a.blobState("bookfile:book-2")).toBe("synced");
    expect((await engine.syncOnce()).blobs).toBe(1);
    expect(a.blobState("bookfile:book-1")).toBe("synced");
  });

  test("asks with one file at a time while the server stays full", async () => {
    const folder = webdavFolder();
    const a = new ModelDevice("dev-a", clock, feedCursorPosition);
    importBook(a, "book-1", fileBytes(300, 1));
    importBook(a, "book-2", fileBytes(100, 2));
    folder.network.inject(fileWrites, { kind: "status", status: 507 }, 1_000);
    const engine = engineOn(a, folder.device("dev-a"));
    await engine.syncOnce();
    const filePuts = () => folder.network.log.filter(fileWrites).length;
    const before = filePuts();
    // Inside the wait nothing is asked; after it, only the smaller file, once.
    await engine.syncOnce();
    expect(filePuts()).toBe(before);
    wall += 31 * 60_000;
    await engine.syncOnce();
    expect(filePuts() - before).toBe(1);
    expect(a.blobState("bookfile:book-1")).toBe("rejected");
    expect(a.blobState("bookfile:book-2")).toBe("rejected");
  });
});
