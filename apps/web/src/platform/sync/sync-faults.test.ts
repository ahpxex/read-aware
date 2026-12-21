/**
 * Named faults and restarts between the engine and a real backend: the relay
 * in process (tests/helpers/sync-relay.ts) and the WebDAV plugin's feed
 * (tests/helpers/sync-webdav.ts), each device the real engine over a store
 * written to the native contract (tests/helpers/sync-model-device.ts). Every
 * test breaks one exchange, or kills the app at one point, and then checks
 * that the next cycles converge without losing, duplicating or re-sending
 * anything. The random runs in sync-model.test.ts combine the same faults;
 * these pin the cases worth naming.
 */
import { describe, expect, test } from "bun:test";
import { ModelDevice } from "@tests/helpers/sync-model-device";
import { feedCursorPosition, webdavFolder } from "@tests/helpers/sync-webdav";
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

describe("WebDAV: a server out of space", () => {
  test("takes the refused file once it has room again, without being told", async () => {
    const folder = webdavFolder();
    const a = new ModelDevice("dev-a", clock, feedCursorPosition);
    const b = new ModelDevice("dev-b", clock, feedCursorPosition);
    const fontKey = importFont(a, "font-1", fileBytes(90));
    importBook(a, "book-1", fileBytes(200, 2));
    // The disk is full: every upload into the blobs tree answers 507.
    folder.network.inject((route) => route.path.includes("/blobs"), { kind: "status", status: 507 }, 1_000);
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
    folder.network.inject((route) => route.path.includes("/blobs"), { kind: "status", status: 507 }, 1_000);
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
    folder.network.inject((route) => route.path.includes("/blobs"), { kind: "status", status: 507 }, 1_000);
    const engine = engineOn(a, folder.device("dev-a"));
    await engine.syncOnce();
    const blobPuts = () =>
      folder.network.log.filter((entry) => entry.method === "PUT" && entry.path.includes("/blobs"));
    const before = blobPuts().length;
    await engine.syncOnce();
    wall += 31 * 60_000;
    await engine.syncOnce();
    // Only the smaller file asked again, once.
    const asked = folder.network.log.slice(-20).filter((entry) => entry.method === "MKCOL" || entry.method === "PUT");
    expect(asked.length).toBeGreaterThan(0);
    expect(blobPuts().length - before).toBeLessThanOrEqual(1);
    expect(a.blobState("bookfile:book-1")).toBe("rejected");
    expect(a.blobState("bookfile:book-2")).toBe("rejected");
  });
});
