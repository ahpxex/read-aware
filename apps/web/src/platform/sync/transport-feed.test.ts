/**
 * The transport feed adapter (dumb per-device batches → the engine's numbered
 * mailbox) and the transport passphrase ritual — plus the same two-device
 * convergence harness the relay path is proven on, run against the REAL
 * engine over an in-memory dumb-storage session.
 */
import { describe, expect, test } from "bun:test";
import type { PluginSyncTransportSession, SealedEventWire } from "@read-aware/plugin-types";
import { deriveMasterKey, fromBase64 } from "../sync-envelope";
import {
  establishEncryptionWithStore,
  NoAccountKeysError,
  transportKeyMaterialStore,
  WrongPassphraseError,
  WrongRecoveryKeyError,
} from "./connect";
import { encodeRecoveryKey, parseRecoveryKey } from "./recovery-key";
import {
  createTransportFeedRelay,
  UNREADABLE_GRACE_MS,
  UNREADABLE_MIN_ATTEMPTS,
  type TransportFeedJournal,
  type TransportFeedStore,
} from "./transport-feed";
import { engineFor, fakeDevice, plain, TEST_KDF } from "./sync-test-kit";

const sealedStub = (id: string, deviceId = "dev-a"): SealedEventWire => ({
  id,
  hlc: { wallMs: 1, counter: 0, deviceId },
  v: 1,
  nonce: "bm9uY2U=",
  ciphertext: "Y2lwaGVy",
});

/** In-memory dumb storage honoring the transport contract. */
function fakeSession(endpointId = "reader@dav.test/base") {
  const batches = new Map<string, SealedEventWire[][]>();
  const metas = new Map<string, Uint8Array>();
  const shelf = new Map<string, Uint8Array>();
  const calls = { list: 0, getBatch: 0 };
  /** `deviceId/index` of listed batches whose reads fail as absent or torn —
   *  a server whose listing runs ahead of its reads, or an upload still in
   *  flight on a server without atomic PUT. */
  const unreadable = new Set<string>();

  const session: PluginSyncTransportSession = {
    endpointId,
    async close() {},
    async probe() {},
    async getMeta(name) {
      return metas.get(name) ?? null;
    },
    async putMetaIfAbsent(name, bytes) {
      if (metas.has(name)) return "exists";
      metas.set(name, bytes);
      return "stored";
    },
    async listEventBatches() {
      calls.list += 1;
      return [...batches.entries()]
        .filter(([, list]) => list.length > 0)
        .map(([deviceId, list]) => ({ deviceId, count: list.length }));
    },
    async getEventBatch(deviceId, index) {
      calls.getBatch += 1;
      if (unreadable.has(`${deviceId}/${index}`)) return null;
      return batches.get(deviceId)?.[index] ?? null;
    },
    async putEventBatch(deviceId, index, events) {
      const list = batches.get(deviceId) ?? [];
      if (list.length !== index) {
        throw new Error(`stale push index ${index}, remote holds ${list.length}`);
      }
      list.push(events);
      batches.set(deviceId, list);
    },
    async putBlob(key, bytes) {
      shelf.set(key, bytes);
    },
    async getBlob(key) {
      return shelf.get(key) ?? null;
    },
    async putBlobPart(key, index, _parts, bytes) {
      shelf.set(`${key}#${index}`, bytes);
    },
    async commitBlob(key, parts) {
      for (let i = 0; i < parts; i += 1) {
        if (!shelf.has(`${key}#${i}`)) throw new Error(`missing part ${i}`);
      }
      const descriptor = new Uint8Array(5);
      descriptor[0] = 2;
      new DataView(descriptor.buffer).setUint32(1, parts, false);
      shelf.set(key, descriptor);
    },
    async getBlobPart(key, index) {
      const part = shelf.get(`${key}#${index}`);
      if (!part) throw new Error("no such part");
      return part;
    },
  };
  return { session, batches, metas, shelf, calls, unreadable };
}

function memoryStore(): TransportFeedStore & { journal: TransportFeedJournal | null } {
  const holder: { journal: TransportFeedJournal | null } = { journal: null };
  return {
    get journal() {
      return holder.journal;
    },
    set journal(value) {
      holder.journal = value;
    },
    load: () => holder.journal,
    save(journal) {
      // Deep copy: the adapter mutates its working object.
      holder.journal = JSON.parse(JSON.stringify(journal)) as TransportFeedJournal;
    },
  };
}

function feedFor(
  remote: ReturnType<typeof fakeSession>,
  deviceId: string,
  store: TransportFeedStore = memoryStore(),
  now?: () => number,
) {
  return createTransportFeedRelay({
    session: async () => remote.session,
    deviceId,
    endpointId: remote.session.endpointId,
    store,
    now,
  });
}

/** A reader that keeps its cursor the way the engine does and restarts (a
 *  fresh feed over the same journal store) before every pull. */
function reader(remote: ReturnType<typeof fakeSession>, store = memoryStore(), clock = { now: 0 }) {
  let cursor = 0;
  const seen: string[] = [];
  return {
    store,
    clock,
    seen,
    get cursor() {
      return cursor;
    },
    set cursor(value: number) {
      cursor = value;
    },
    async pull(limit = 100) {
      const feed = feedFor(remote, "dev-a", store, () => clock.now);
      for (;;) {
        const page = await feed.pullEvents(cursor, limit);
        seen.push(...page.events.map((event) => event.id));
        // Like the engine: the cursor is committed only for a page that
        // carried events, and a short page ends the pull.
        if (page.events.length > 0) cursor = page.next;
        if (page.events.length < limit) return;
      }
    },
  };
}

describe("transport feed: push", () => {
  test("assigns dense batch indexes derived from the remote listing", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-a", [[sealedStub("old")]]);
    const feed = feedFor(remote, "dev-a");
    const seqs = await feed.pushEvents([sealedStub("e1"), sealedStub("e2")]);
    expect(remote.batches.get("dev-a")).toHaveLength(2);
    expect(Object.keys(seqs).sort()).toEqual(["e1", "e2"]);
    await feed.pushEvents([sealedStub("e3")]);
    expect(remote.batches.get("dev-a")).toHaveLength(3);
  });

  test("re-derives the push index from the listing after a failure", async () => {
    const remote = fakeSession();
    const feed = feedFor(remote, "dev-a");
    await feed.pushEvents([sealedStub("e1")]);
    // Another actor (a lost-ack ghost of ourselves) appended batch 1.
    remote.batches.get("dev-a")!.push([sealedStub("ghost")]);
    await expect(feed.pushEvents([sealedStub("e2")])).rejects.toThrow(/stale push index/);
    // The retry lists again and lands on the next free index.
    await feed.pushEvents([sealedStub("e2")]);
    expect(remote.batches.get("dev-a")).toHaveLength(3);
  });
});

describe("transport feed: pull", () => {
  test("serves foreign batches in journal order and skips its own", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-a", [[sealedStub("mine")]]);
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b"), sealedStub("b2", "dev-b")]]);
    remote.batches.set("dev-c", [[sealedStub("c1", "dev-c")]]);
    const feed = feedFor(remote, "dev-a");
    const page = await feed.pullEvents(0, 10);
    expect(page.events.map((event) => event.id).sort()).toEqual(["b1", "b2", "c1"]);
    // The cursor is batch-granular: all three journal entries are consumed.
    const done = await feed.pullEvents(page.next, 10);
    expect(done.events).toEqual([]);
    expect(done.next).toBe(page.next);
  });

  test("re-serving the same cursor yields the same events (crash replay)", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")], [sealedStub("b2", "dev-b")]]);
    const store = memoryStore();
    const feed = feedFor(remote, "dev-a", store);
    const first = await feed.pullEvents(0, 1);
    const again = await feed.pullEvents(0, 1);
    expect(again.events.map((e) => e.id)).toEqual(first.events.map((e) => e.id));
    expect(again.next).toBe(first.next);
  });

  test("fills a page across batches so a short page really means the end", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [
      [sealedStub("b1", "dev-b")],
      [sealedStub("b2", "dev-b")],
      [sealedStub("b3", "dev-b")],
    ]);
    const feed = feedFor(remote, "dev-a");
    const page = await feed.pullEvents(0, 2);
    expect(page.events).toHaveLength(2);
    const rest = await feed.pullEvents(page.next, 2);
    expect(rest.events.map((event) => event.id)).toEqual(["b3"]);
  });

  test("refreshes the listing before ever declaring a short page", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")]]);
    const store = memoryStore();
    const feed = feedFor(remote, "dev-a", store);
    const first = await feed.pullEvents(0, 10);
    // New remote data lands between cycles; the journal is stale.
    remote.batches.get("dev-b")!.push([sealedStub("b2", "dev-b")]);
    const page = await feed.pullEvents(first.next, 10);
    expect(page.events.map((e) => e.id)).toEqual(["b2"]);
  });

  test("a journal lost while the remote grew misses no batch, whatever order the rebuild lists them in", async () => {
    const remote = fakeSession();
    const device = reader(remote);
    remote.batches.set("dev-c", [[sealedStub("c1", "dev-c")]]);
    await device.pull();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")]]);
    remote.batches.get("dev-c")!.push([sealedStub("c2", "dev-c")]);
    await device.pull();
    // Discovery order was c1, b1, c2; a rebuild lists device by device.
    device.store.journal = null;
    remote.batches.get("dev-b")!.push([sealedStub("b2", "dev-b")]);
    await device.pull();
    expect(new Set(device.seen)).toEqual(new Set(["c1", "b1", "c2", "b2"]));
  });

  test("a journal rolled back to an older save misses no batch", async () => {
    const remote = fakeSession();
    const device = reader(remote);
    remote.batches.set("dev-c", [[sealedStub("c1", "dev-c")]]);
    await device.pull();
    const older = structuredClone(device.store.journal);
    remote.batches.get("dev-c")!.push([sealedStub("c2", "dev-c")]);
    remote.batches.set("dev-d", [[sealedStub("d1", "dev-d")]]);
    await device.pull();
    // The KV write behind the newer journal is lost; the cursor (SQLite)
    // kept its position. Meanwhile a device that sorts first appears.
    device.store.journal = older;
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")]]);
    remote.batches.get("dev-d")!.push([sealedStub("d2", "dev-d")]);
    await device.pull();
    expect(new Set(device.seen)).toEqual(new Set(["c1", "c2", "d1", "b1", "d2"]));
  });

  test("a lost journal rebuilt to the same prefix resumes without reading anything again", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")]]);
    remote.batches.set("dev-c", [[sealedStub("c1", "dev-c")]]);
    const device = reader(remote);
    await device.pull();
    // Rebuilt from an unchanged remote: the same prefix, so the same digest.
    device.store.journal = null;
    const reads = remote.calls.getBatch;
    await device.pull();
    expect(remote.calls.getBatch).toBe(reads);
    remote.batches.get("dev-b")!.push([sealedStub("b2", "dev-b")]);
    await device.pull();
    expect(device.seen).toEqual(["b1", "c1", "b2"]);
  });

  test("a journal lost while it still owed a batch is not resumed, even when the rebuild lists the same order", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")], [sealedStub("b2", "dev-b")]]);
    remote.unreadable.add("dev-b/0");
    const device = reader(remote);
    await device.pull();
    expect(device.seen).toEqual(["b2"]);
    device.store.journal = null;
    remote.unreadable.clear();
    await device.pull();
    expect(device.seen).toContain("b1");
  });

  test("a journal whose unread records are damaged is discarded, not trusted without them", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")], [sealedStub("b2", "dev-b")]]);
    remote.unreadable.add("dev-b/0");
    const device = reader(remote);
    await device.pull();
    expect(device.seen).toEqual(["b2"]);
    // The debt for b1 is unreadable bookkeeping now; dropping just the record
    // would forget b1 for good.
    device.store.journal = { ...device.store.journal!, unread: [{ device: "x" } as never] };
    remote.unreadable.clear();
    await device.pull();
    expect(device.seen).toContain("b1");
  });

  test("a cursor from a build without journal digests reads the mailbox again once", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")], [sealedStub("b2", "dev-b")]]);
    const device = reader(remote);
    await device.pull();
    // An older build stored the bare journal position.
    device.cursor = 2;
    await device.pull();
    expect(device.seen).toEqual(["b1", "b2", "b1", "b2"]);
    await device.pull();
    expect(device.seen).toEqual(["b1", "b2", "b1", "b2"]);
  });

  test("serves known journal entries without touching the remote listing", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")], [sealedStub("b2", "dev-b")]]);
    const store = memoryStore();
    const feed = feedFor(remote, "dev-a", store);
    await feed.pullEvents(0, 10);
    const listingsBefore = remote.calls.list;
    // A crash-replay of an already-journaled position needs no listing.
    await feed.pullEvents(0, 2);
    expect(remote.calls.list).toBe(listingsBefore);
  });
});

describe("transport feed: listed batches that cannot be read", () => {
  const HOUR = 60 * 60 * 1000;

  test("a batch that is not readable yet is read on a later pull instead of being skipped", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")]]);
    remote.unreadable.add("dev-b/0");
    const device = reader(remote);
    await device.pull();
    expect(device.seen).toEqual([]);
    // The upload finishes (or the server's reads catch up with its listing).
    remote.unreadable.clear();
    await device.pull();
    expect(device.seen).toEqual(["b1"]);
    // Read once, owed no longer: later pulls neither re-serve nor re-read it.
    const reads = remote.calls.getBatch;
    await device.pull();
    expect(device.seen).toEqual(["b1"]);
    expect(remote.calls.getBatch).toBe(reads);
  });

  test("a crash after an owed batch was read, before its cursor was stored, replays that page alone", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")], [sealedStub("b2", "dev-b")]]);
    remote.batches.set("dev-c", [[sealedStub("c1", "dev-c")]]);
    remote.unreadable.add("dev-b/0");
    const device = reader(remote);
    await device.pull();
    expect(device.seen.sort()).toEqual(["b2", "c1"]);
    remote.unreadable.clear();
    // The pull that reads the owed batch saves the journal; the app dies
    // before the engine applies the page and stores its cursor.
    const stored = device.cursor;
    const lost = await feedFor(remote, "dev-a", device.store).pullEvents(stored, 100);
    expect(lost.events.map((event) => event.id)).toEqual(["b1"]);
    // Restarted on the stored cursor: the same page again — not the whole
    // mailbox read from the start because the paid debt changed the journal.
    const reads = remote.calls.getBatch;
    const replay = await feedFor(remote, "dev-a", device.store).pullEvents(stored, 100);
    expect(replay.events.map((event) => event.id)).toEqual(["b1"]);
    expect(replay.next).toBe(lost.next);
    expect(remote.calls.getBatch - reads).toBe(1);
    // Once that cursor is stored, the batch is neither served nor read again.
    device.cursor = replay.next;
    const after = remote.calls.getBatch;
    await device.pull();
    expect(remote.calls.getBatch).toBe(after);
  });

  test("a read batch that fails when its page is replayed is owed again, not dropped", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")], [sealedStub("b2", "dev-b")]]);
    remote.unreadable.add("dev-b/0");
    const device = reader(remote);
    await device.pull();
    remote.unreadable.clear();
    const stored = device.cursor;
    await feedFor(remote, "dev-a", device.store).pullEvents(stored, 100);
    // The crash replay finds the server's read failing again.
    remote.unreadable.add("dev-b/0");
    device.clock.now += 10 * UNREADABLE_GRACE_MS;
    await device.pull();
    expect(device.seen).toEqual(["b2"]);
    expect(device.store.journal?.unread).toMatchObject([{ attempts: 1 }]);
    expect(device.store.journal?.unread?.[0].givenUp).toBeUndefined();
    remote.unreadable.clear();
    await device.pull();
    expect(device.seen).toEqual(["b2", "b1"]);
  });

  test("an unreadable batch holds back no other batch", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")], [sealedStub("b2", "dev-b")]]);
    remote.batches.set("dev-c", [[sealedStub("c1", "dev-c")]]);
    remote.unreadable.add("dev-b/0");
    const device = reader(remote);
    await device.pull();
    expect(device.seen.sort()).toEqual(["b2", "c1"]);
    remote.unreadable.clear();
    await device.pull();
    expect(device.seen.sort()).toEqual(["b1", "b2", "c1"]);
  });

  test("the debt survives a pull whose page carried nothing", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")]]);
    remote.unreadable.add("dev-b/0");
    const device = reader(remote);
    // Several empty pulls: the engine never commits their cursor.
    await device.pull();
    await device.pull();
    await device.pull();
    remote.unreadable.clear();
    await device.pull();
    expect(device.seen).toEqual(["b1"]);
  });

  test("a batch unreadable past the grace period is given up as a torn write", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("torn", "dev-b")], [sealedStub("b2", "dev-b")]]);
    remote.unreadable.add("dev-b/0");
    const device = reader(remote);
    await device.pull();
    expect(device.seen).toEqual(["b2"]);
    // Many reads inside the grace period never give it up…
    for (let i = 0; i < 5; i += 1) {
      device.clock.now += HOUR;
      await device.pull();
    }
    expect(device.store.journal?.unread).toMatchObject([{ attempts: 6 }]);
    expect(device.store.journal?.unread?.[0].givenUp).toBeUndefined();
    // …a read after it does, and from then on the batch costs nothing.
    device.clock.now += UNREADABLE_GRACE_MS;
    await device.pull();
    expect(device.store.journal?.unread).toMatchObject([{ givenUp: true }]);
    const reads = remote.calls.getBatch;
    const length = device.store.journal?.order.length;
    await device.pull();
    await device.pull();
    expect(remote.calls.getBatch).toBe(reads);
    expect(device.store.journal?.order.length).toBe(length);
    expect(device.seen).toEqual(["b2"]);
  });

  test("a given-up batch stays given up when its position is served again", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("torn", "dev-b")]]);
    remote.unreadable.add("dev-b/0");
    // Nothing else arrives, so no page carries events and the engine never
    // commits a cursor: every pull re-serves the journal from the start.
    const device = reader(remote);
    for (let i = 0; i < UNREADABLE_MIN_ATTEMPTS; i += 1) {
      await device.pull();
      device.clock.now += UNREADABLE_GRACE_MS;
    }
    expect(device.store.journal?.unread).toMatchObject([{ givenUp: true }]);
    const reads = remote.calls.getBatch;
    device.clock.now += 10 * UNREADABLE_GRACE_MS;
    await device.pull();
    await device.pull();
    expect(remote.calls.getBatch).toBe(reads);
    expect(device.store.journal?.unread).toMatchObject([{ givenUp: true }]);
  });

  test("the grace period alone does not give up a batch read too few times", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")]]);
    remote.unreadable.add("dev-b/0");
    const device = reader(remote);
    await device.pull();
    // A device that syncs once every few days.
    device.clock.now += 3 * UNREADABLE_GRACE_MS;
    await device.pull();
    expect(UNREADABLE_MIN_ATTEMPTS).toBeGreaterThan(2);
    remote.unreadable.clear();
    await device.pull();
    expect(device.seen).toEqual(["b1"]);
  });

  test("a pull whose journal cannot be saved hands out nothing", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[sealedStub("b1", "dev-b")]]);
    const store: TransportFeedStore = {
      load: () => null,
      save: () => Promise.reject(new Error("disk full")),
    };
    await expect(feedFor(remote, "dev-a", store).pullEvents(0, 10)).rejects.toThrow("disk full");
  });

  test("a batch that really holds no events is consumed once", async () => {
    const remote = fakeSession();
    remote.batches.set("dev-b", [[], [sealedStub("b2", "dev-b")]]);
    const device = reader(remote);
    await device.pull();
    expect(device.seen).toEqual(["b2"]);
    expect(device.store.journal?.unread ?? []).toEqual([]);
  });
});

describe("transport key material", () => {
  const derive = (p: string, s: string) => deriveMasterKey(p, s, TEST_KDF);
  const passphrase = (value: string) => ({ kind: "passphrase" as const, passphrase: value });
  const recoveryKey = (masterKeyBase64: string) => ({
    kind: "recoveryKey" as const,
    masterKey: parseRecoveryKey(encodeRecoveryKey(fromBase64(masterKeyBase64))),
  });

  test("first device mints and publishes; the second verifies with the same passphrase", async () => {
    const remote = fakeSession();
    const store = transportKeyMaterialStore(remote.session);
    const first = await establishEncryptionWithStore(store, passphrase("共享口令"), {
      derive,
      kdfParams: TEST_KDF,
    });
    expect(first.createdKeys).toBe(true);
    const second = await establishEncryptionWithStore(store, passphrase("共享口令"), { derive });
    expect(second).toEqual({ masterKeyBase64: first.masterKeyBase64, createdKeys: false });
  });

  test("a wrong passphrase fails loudly against published material", async () => {
    const remote = fakeSession();
    const store = transportKeyMaterialStore(remote.session);
    await establishEncryptionWithStore(store, passphrase("正确口令"), { derive, kdfParams: TEST_KDF });
    await expect(establishEncryptionWithStore(store, passphrase("错误口令"), { derive })).rejects.toThrow(
      WrongPassphraseError,
    );
  });

  test("a later device opens the remote with the recovery key instead of the passphrase", async () => {
    const remote = fakeSession();
    const store = transportKeyMaterialStore(remote.session);
    const first = await establishEncryptionWithStore(store, passphrase("忘掉的口令"), { derive, kdfParams: TEST_KDF });
    const recovered = await establishEncryptionWithStore(store, recoveryKey(first.masterKeyBase64), {
      // The recovery key needs no derivation at all.
      derive: () => {
        throw new Error("a recovery key must not run the KDF");
      },
    });
    expect(recovered).toEqual({ masterKeyBase64: first.masterKeyBase64, createdKeys: false });
  });

  test("another account's recovery key is refused as a wrong recovery key", async () => {
    const remote = fakeSession();
    const store = transportKeyMaterialStore(remote.session);
    await establishEncryptionWithStore(store, passphrase("正确口令"), { derive, kdfParams: TEST_KDF });
    const elsewhere = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");
    const refusal = establishEncryptionWithStore(store, recoveryKey(elsewhere), { derive });
    await expect(refusal).rejects.toThrow(WrongRecoveryKeyError);
    await expect(establishEncryptionWithStore(store, recoveryKey(elsewhere), { derive })).rejects.toThrow(
      WrongPassphraseError,
    );
  });

  test("a recovery key never mints: a remote without key material is refused and left untouched", async () => {
    const remote = fakeSession();
    const store = transportKeyMaterialStore(remote.session);
    const someKey = Buffer.from(new Uint8Array(32).fill(7)).toString("base64");
    await expect(establishEncryptionWithStore(store, recoveryKey(someKey), { derive })).rejects.toThrow(
      NoAccountKeysError,
    );
    expect(remote.metas.has("keys")).toBe(false);
  });

  test("losing the publish race adopts the winner's material", async () => {
    const remote = fakeSession();
    const winner = transportKeyMaterialStore(remote.session);
    const winnerKey = await establishEncryptionWithStore(winner, passphrase("共享口令"), {
      derive,
      kdfParams: TEST_KDF,
    });
    // The loser raced past `load()` before the winner published: its
    // publish must come back "exists" and verify against the winner's salt.
    const loser = transportKeyMaterialStore({
      getMeta: async (name) => {
        return remote.session.getMeta(name);
      },
      putMetaIfAbsent: remote.session.putMetaIfAbsent,
    });
    const loserKey = await establishEncryptionWithStore(loser, passphrase("共享口令"), {
      derive,
      kdfParams: TEST_KDF,
    });
    expect(loserKey).toEqual({ masterKeyBase64: winnerKey.masterKeyBase64, createdKeys: false });
  });

  test("corrupt key material fails closed instead of minting over it", async () => {
    const remote = fakeSession();
    remote.metas.set("keys", new TextEncoder().encode("{not json"));
    const store = transportKeyMaterialStore(remote.session);
    await expect(establishEncryptionWithStore(store, passphrase("任意口令"), { derive })).rejects.toThrow(
      /not valid JSON/,
    );
  });
});

describe("two devices over dumb storage", () => {
  test("bidirectional convergence and blob flow through the real engine", async () => {
    const remote = fakeSession();
    const deviceA = fakeDevice();
    const deviceB = fakeDevice();
    const engineA = engineFor(deviceA, feedFor(remote, "device-a"));
    const engineB = engineFor(deviceB, feedFor(remote, "device-b"));

    for (let i = 1; i <= 5; i += 1) {
      deviceA.commitLocal(plain(`a${i}`, 1_000 + i, "device-a", `甲${i}`));
    }
    for (let i = 1; i <= 3; i += 1) {
      deviceB.commitLocal(plain(`b${i}`, 2_000 + i, "device-b", `乙${i}`));
    }
    deviceA.putLocalBlob("bookfile:shared", new TextEncoder().encode("整本书的字节"));

    // Two rounds: round one exchanges what each side held; round two picks up
    // what the other side pushed during round one.
    await engineA.syncOnce();
    await engineB.syncOnce();
    await engineA.syncOnce();

    const idsA = deviceA.applied.map((event) => event.id).sort();
    const idsB = deviceB.applied.map((event) => event.id).sort();
    expect(idsA).toEqual(["a1", "a2", "a3", "a4", "a5", "b1", "b2", "b3"]);
    expect(idsB).toEqual(idsA);
    expect(deviceA.outbox).toEqual([]);
    expect(deviceB.outbox).toEqual([]);

    // The blob rode along sealed; B fetches and decrypts it lazily.
    expect(await engineB.fetchBlob("bookfile:shared")).toBe("fetched");
    expect(new TextDecoder().decode(deviceB.blobs.get("bookfile:shared")!)).toBe("整本书的字节");

    // Nothing on the remote is plaintext: not the events, not the blob.
    const everything = [
      ...[...remote.batches.values()].flat().flatMap((batch) => batch.map((event) => JSON.stringify(event))),
      ...[...remote.shelf.values()].map((bytes) => new TextDecoder().decode(bytes)),
    ].join("\n");
    expect(everything).not.toContain("甲");
    expect(everything).not.toContain("乙");
    expect(everything).not.toContain("整本书");
    expect(everything).not.toContain("highlight.created");
  });

  test("a bootstrap device replays the whole history from the remote", async () => {
    const remote = fakeSession();
    const deviceA = fakeDevice();
    const engineA = engineFor(deviceA, feedFor(remote, "device-a"));
    for (let i = 1; i <= 7; i += 1) {
      deviceA.commitLocal(plain(`a${i}`, 1_000 + i, "device-a", `第${i}条`));
    }
    await engineA.syncOnce();

    const fresh = fakeDevice();
    const engineFresh = engineFor(fresh, feedFor(remote, "device-new"));
    await engineFresh.syncOnce();
    expect(fresh.applied.map((event) => event.id).sort()).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7"]);
  });
});
