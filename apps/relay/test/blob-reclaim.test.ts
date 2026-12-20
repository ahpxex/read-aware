/**
 * Relay-space reclamation: the client deletes blobs its projections no longer
 * name (apps/web blob-reclaim.ts). The relay's part is a delete that waits for
 * a caller who has seen every event, an announced deletion feed, and a ledger
 * that gives the room back — including to an account a lapsed plan left over
 * its free quota.
 */
import { describe, expect, test } from "bun:test";
import { del, get, login, makeRelay, newMailboxCore, post, putBytes, sealed } from "./harness";

const ADMIN = "admin-secret-token";
type Handle = (req: Request) => Promise<Response>;

const feed = async (handle: Handle, session: string, after = 0, limit?: number) => {
  const query = limit === undefined ? `after=${after}` : `after=${after}&limit=${limit}`;
  const res = await handle(get(`/v1/blob-deletions?${query}`, session));
  expect(res.status).toBe(200);
  return (await res.json()) as { keys: string[]; next: number };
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
    expect(first).toEqual({ keys: ["bookfile:b1", "cover:b1", "bookfile:b2"], next: 3 });

    // Uploaded again and deleted again: a reader already past its old row
    // must still learn of the new deletion. Deleting an absent key (another
    // device's redundant delete) is announced too.
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(4), session));
    await handle(del("/v1/blobs/bookfile%3Ab1", session));
    await handle(del("/v1/blobs/snapshot%3Agone", session));
    expect(await feed(handle, session, first.next)).toEqual({ keys: ["bookfile:b1", "snapshot:gone"], next: 5 });
    expect((await feed(handle, session)).keys).toEqual(["cover:b1", "bookfile:b2", "bookfile:b1", "snapshot:gone"]);
  });

  test("pages with the pull's bounds and stays per account", async () => {
    const { handle } = makeRelay({ maxPullLimit: 2 });
    const a = await login(handle, "a@example.com");
    const b = await login(handle, "b@example.com");
    for (const id of ["1", "2", "3"]) await handle(del(`/v1/blobs/bookfile%3Ab${id}`, a.session));
    const page = await feed(handle, a.session, 0, 50);
    expect(page).toEqual({ keys: ["bookfile:b1", "bookfile:b2"], next: 2 });
    expect(await feed(handle, a.session, page.next)).toEqual({ keys: ["bookfile:b3"], next: 3 });
    expect(await feed(handle, a.session, 3)).toEqual({ keys: [], next: 3 });
    expect(await feed(handle, b.session)).toEqual({ keys: [], next: 0 });
    expect((await handle(get("/v1/blob-deletions?after=-1", a.session))).status).toBe(400);
    expect((await handle(post("/v1/blob-deletions", {}, a.session))).status).toBe(405);
  });

  test("goes with the mailbox when the account is wiped", () => {
    const core = newMailboxCore();
    core.recordBlobDeletion("bookfile:b1", new Date(0).toISOString());
    expect(core.blobDeletionsAfter(0, 10).keys).toEqual(["bookfile:b1"]);
    core.wipe();
    expect(core.blobDeletionsAfter(0, 10)).toEqual({ keys: [], next: 0 });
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
