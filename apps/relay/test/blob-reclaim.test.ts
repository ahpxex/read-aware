/**
 * Relay-space reclamation: the client deletes blobs its projections no longer
 * name (apps/web blob-reclaim.ts). The relay's part is a delete that waits for
 * a caller who has seen every event, an announced deletion feed, and a ledger
 * that gives the room back — including to an account a lapsed plan left over
 * its free quota.
 */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { BLOB_DELETION_GRACE_MS, MailboxCore } from "../src/mailbox-core";
import { del, get, login, makeRelay, newMailboxCore, post, putBytes, sealed, sqlOver, transactOver } from "./harness";

const ADMIN = "admin-secret-token";
type Handle = (req: Request) => Promise<Response>;

const feed = async (handle: Handle, session: string, after = 0, limit?: number) => {
  const query = limit === undefined ? `after=${after}` : `after=${after}&limit=${limit}`;
  const res = await handle(get(`/v1/blob-deletions?${query}`, session));
  expect(res.status).toBe(200);
  return (await res.json()) as { keys: string[]; next: number; prunedThrough: number };
};
const usedBytes = async (handle: Handle, session: string) =>
  ((await (await handle(get("/v1/account", session))).json()) as { blobBytesUsed: number }).blobBytesUsed;

describe("a conditional delete", () => {
  test("waits while the mailbox holds events past the caller's frontier", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await handle(putBytes("/v1/blobs/userfont%3Aabc", new Uint8Array(12), session));
    await handle(post("/v1/events", { events: [sealed(), sealed()] }, session));

    const stale = await handle(del("/v1/blobs/userfont%3Aabc?frontier=1", session));
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { code: string }).code).toBe("relay/conflict");
    expect((await handle(get("/v1/blobs/userfont%3Aabc", session))).status).toBe(200);
    expect(await usedBytes(handle, session)).toBe(12);
    expect((await feed(handle, session)).keys).toEqual([]);

    expect((await handle(del("/v1/blobs/userfont%3Aabc?frontier=2", session))).status).toBe(204);
    expect((await handle(get("/v1/blobs/userfont%3Aabc", session))).status).toBe(404);
    expect(await usedBytes(handle, session)).toBe(0);
  });

  test("refuses a malformed frontier", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    expect((await handle(del("/v1/blobs/bookfile%3Ab1?frontier=-1", session))).status).toBe(400);
    expect((await handle(del("/v1/blobs/bookfile%3Ab1?frontier=x", session))).status).toBe(400);
  });
});

describe("the deletion feed", () => {
  test("lists deleted keys in delete order and renumbers a key deleted again", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    for (const key of ["bookfile%3Ab1", "cover%3Ab1", "bookfile%3Ab2"]) {
      await handle(putBytes(`/v1/blobs/${key}`, new Uint8Array(4), session));
      expect((await handle(del(`/v1/blobs/${key}?frontier=0`, session))).status).toBe(204);
    }
    const first = await feed(handle, session);
    expect(first.keys).toEqual(["bookfile:b1", "cover:b1", "bookfile:b2"]);
    expect(first.prunedThrough).toBe(0);

    // Uploaded again and deleted again: a reader already past its old row
    // must still learn of the new deletion.
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(4), session));
    await handle(del("/v1/blobs/bookfile%3Ab1", session));
    const second = await feed(handle, session, first.next);
    expect(second.keys).toEqual(["bookfile:b1"]);
    expect((await feed(handle, session)).keys).toEqual(["cover:b1", "bookfile:b2", "bookfile:b1"]);
  });

  test("a chunked blob, even one only staged, is announced when deleted", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=0&parts=2", new Uint8Array(4), session));
    await handle(del("/v1/blobs/bookfile%3Ab1", session));
    expect((await feed(handle, session)).keys).toEqual(["bookfile:b1"]);
  });

  test("deleting keys the relay never held writes nothing, however often", async () => {
    const { handle, blobDeletionRows } = makeRelay();
    const { session, accountId } = await login(handle, "reader@example.com");
    for (let i = 0; i < 200; i += 1) {
      expect((await handle(del(`/v1/blobs/bookfile%3Anever-${i}`, session))).status).toBe(204);
      expect((await handle(del("/v1/blobs/bookfile%3Asame", session))).status).toBe(204);
    }
    expect(blobDeletionRows(accountId)).toBe(0);
    expect(await feed(handle, session)).toEqual({ keys: [], next: 0, prunedThrough: 0 });
    // A real deletion repeated stays one row.
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(4), session));
    for (let i = 0; i < 5; i += 1) await handle(del("/v1/blobs/bookfile%3Ab1", session));
    expect(blobDeletionRows(accountId)).toBe(1);
  });

  /** A deletion of `key` from its note to its announcement. */
  const deleteKey = (core: ReturnType<typeof newMailboxCore>, key: string, nowMs = 0) =>
    core.settleBlobDeletion(core.noteBlobDeletion(key, nowMs)!, key, true, nowMs);

  test("a deletion cut off before its announcement is announced by the retry", () => {
    const core = newMailboxCore();
    core.noteBlobDeletion("bookfile:b1", 0);
    // Noted but not announced: no reader may act on it while the bytes remain.
    expect(core.blobDeletionsAfter(0, 10, 0).keys).toEqual([]);
    // The retry finds the bytes gone, and the first one's note.
    const retry = core.noteBlobDeletion("bookfile:b1", 1)!;
    core.settleBlobDeletion(retry, "bookfile:b1", false, 1);
    expect(core.blobDeletionsAfter(0, 10, 1).keys).toEqual(["bookfile:b1"]);
  });

  test("a deletion nobody retries is announced by the feed itself", () => {
    const core = newMailboxCore();
    core.noteBlobDeletion("bookfile:b1", 0);
    expect(core.blobDeletionsAfter(0, 10, BLOB_DELETION_GRACE_MS - 1).keys).toEqual([]);
    const { keys, next } = core.blobDeletionsAfter(0, 10, BLOB_DELETION_GRACE_MS);
    expect(keys).toEqual(["bookfile:b1"]);
    // Once: the note is gone.
    expect(core.blobDeletionsAfter(next, 10, 3 * BLOB_DELETION_GRACE_MS).keys).toEqual([]);
  });

  test("a deletion that found nothing takes back its own note and no other", () => {
    const core = newMailboxCore();
    const finding = core.noteBlobDeletion("bookfile:b1", 0)!;
    const empty = core.noteBlobDeletion("bookfile:b1", 0)!;
    core.settleBlobDeletion(empty, "bookfile:b1", false, 0);
    const { next } = core.blobDeletionsAfter(0, 10, 0);
    core.settleBlobDeletion(finding, "bookfile:b1", true, 0);
    expect(core.blobDeletionsAfter(next, 10, 0).keys).toEqual(["bookfile:b1"]);
    // Alone, a deletion that found nothing leaves the feed as it was.
    const after = core.blobDeletionsAfter(0, 10, 0).next;
    core.settleBlobDeletion(core.noteBlobDeletion("bookfile:b1", 0)!, "bookfile:b1", false, 0);
    expect(core.blobDeletionsAfter(after, 10, 0).keys).toEqual([]);
  });

  test("deletions an earlier build left unannounced are announced after the upgrade", () => {
    const db = new Database(":memory:");
    const core = new MailboxCore(sqlOver(db), transactOver(db));
    core.ensureSchema();
    db.exec(`INSERT INTO blob_deletions (blob_key, announced, deleted_at)
             VALUES ('bookfile:done', 1, ''), ('bookfile:begun', 0, '');
             UPDATE blob_deletions_meta SET row_count = 2`);
    core.ensureSchema();
    expect(core.blobDeletionCount()).toBe(1);
    expect(core.blobDeletionsAfter(0, 10, Date.now()).keys).toEqual(["bookfile:done", "bookfile:begun"]);
    expect(core.blobDeletionCount()).toBe(2);
  });

  test("past its cap the feed drops its oldest rows and says how far it pruned", () => {
    const core = newMailboxCore(3);
    for (const id of ["1", "2", "3", "4", "5"]) deleteKey(core, `bookfile:b${id}`);
    expect(core.blobDeletionCount()).toBe(3);
    const page = core.blobDeletionsAfter(0, 10, 0);
    expect(page.keys).toEqual(["bookfile:b3", "bookfile:b4", "bookfile:b5"]);
    // A reader whose cursor is below this missed deletions.
    expect(page.prunedThrough).toBeGreaterThan(0);
    expect(page.prunedThrough).toBeLessThan(core.blobDeletionsAfter(0, 1, 0).next);
  });

  test("the cap drops announced rows only, never a deletion under way", () => {
    const core = newMailboxCore(3);
    const notes = ["2", "3", "4"].map((id) => core.noteBlobDeletion(`bookfile:b${id}`, 0)!);
    // As many as may be under way: the next is refused rather than any dropped.
    expect(core.noteBlobDeletion("bookfile:b5", 0)).toBeNull();
    // Every one of them survives to be announced.
    ["2", "3", "4"].forEach((id, i) => core.settleBlobDeletion(notes[i], `bookfile:b${id}`, true, 0));
    expect(core.blobDeletionsAfter(0, 10, 0).keys).toEqual(["bookfile:b2", "bookfile:b3", "bookfile:b4"]);
    expect(core.noteBlobDeletion("bookfile:b5", 0)).not.toBeNull();
  });

  test("an account with too many deletions under way refuses the next delete and keeps its bytes", async () => {
    const relay = makeRelay();
    const { session, accountId } = await login(relay.handle, "reader@example.com");
    relay.fillBlobDeletionNotes(accountId);
    await relay.handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(12), session));
    const refused = await relay.handle(del("/v1/blobs/bookfile%3Ab1", session));
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { code: string }).code).toBe("relay/blob-deletion-backlog");
    expect((await relay.handle(get("/v1/blobs/bookfile%3Ab1", session))).status).toBe(200);
    expect(await usedBytes(relay.handle, session)).toBe(12);
  });

  test("pages with the pull's bounds and stays per account", async () => {
    const { handle } = makeRelay({ maxPullLimit: 2 });
    const a = await login(handle, "a@example.com");
    const b = await login(handle, "b@example.com");
    for (const id of ["1", "2", "3"]) {
      await handle(putBytes(`/v1/blobs/bookfile%3Ab${id}`, new Uint8Array(4), a.session));
      await handle(del(`/v1/blobs/bookfile%3Ab${id}`, a.session));
    }
    const page = await feed(handle, a.session, 0, 50);
    expect(page.keys).toEqual(["bookfile:b1", "bookfile:b2"]);
    const rest = await feed(handle, a.session, page.next);
    expect(rest.keys).toEqual(["bookfile:b3"]);
    expect((await feed(handle, a.session, rest.next)).keys).toEqual([]);
    expect((await feed(handle, b.session)).keys).toEqual([]);
    expect((await handle(get("/v1/blob-deletions?after=-1", a.session))).status).toBe(400);
    expect((await handle(post("/v1/blob-deletions", {}, a.session))).status).toBe(405);
  });

  test("goes with the mailbox when the account is wiped", () => {
    const core = newMailboxCore();
    deleteKey(core, "bookfile:b1");
    const underWay = core.noteBlobDeletion("bookfile:b2", 0)!;
    expect(core.blobDeletionsAfter(0, 10, 0).keys).toEqual(["bookfile:b1"]);
    core.wipe();
    // A request the deletion of the account overtook settles into nothing.
    core.settleBlobDeletion(underWay, "bookfile:b2", true, 0);
    expect(core.blobDeletionsAfter(0, 10, 0)).toEqual({ keys: [], next: 0, prunedThrough: 0 });
    expect(core.blobDeletionCount()).toBe(0);
  });
});

describe("deleting gives the room back", () => {
  test("an account a lapsed plan left over its free quota uploads again once it deletes", async () => {
    const { handle, advance } = makeRelay({ adminToken: ADMIN, maxAccountBlobBytes: 20 });
    const { session } = await login(handle, "reader@example.com");
    const day = 24 * 60 * 60 * 1000;
    await handle(
      post("/v1/admin/tier", { email: "reader@example.com", tier: "pro", expiresAtMs: 1_755_000_000_000 + day }, ADMIN),
    );
    await handle(putBytes("/v1/blobs/bookfile%3Aold1", new Uint8Array(15), session));
    await handle(putBytes("/v1/blobs/bookfile%3Aold2", new Uint8Array(15), session));
    advance(2 * day);

    // Back on free (20 bytes) holding 30: every new upload is refused.
    const refused = await handle(putBytes("/v1/blobs/bookfile%3Anew", new Uint8Array(5), session));
    expect(refused.status).toBe(413);
    // Removing a book on the device deletes its file here; the ledger follows.
    expect((await handle(del("/v1/blobs/bookfile%3Aold1?frontier=0", session))).status).toBe(204);
    expect(await usedBytes(handle, session)).toBe(15);
    expect((await handle(putBytes("/v1/blobs/bookfile%3Anew", new Uint8Array(5), session))).status).toBe(200);
    expect(await usedBytes(handle, session)).toBe(20);
  });
});
