/**
 * The account's two storage ledgers (core `syncBlobLedger`): files — book
 * files, covers, fonts — against the plan's storage, and reading data —
 * event bodies and published checkpoints — against a fair-use ceiling of its
 * own. A library that fills the free plan's files must never stop a long
 * note or chat from syncing, and every write path keeps each ledger exact.
 */
import { describe, expect, test } from "bun:test";
import type { AccountResponse } from "@read-aware/core";
import { del, get, login, makeRelay, post, putBytes } from "./harness";

type Handle = (req: Request) => Promise<Response>;

const BODY = `eventbody:${"ab".repeat(32)}`;
const OTHER_BODY = `eventbody:${"cd".repeat(32)}`;
const UPLOAD = "e".repeat(32);
const NEXT_UPLOAD = "f".repeat(32);

const blobPath = (key: string, query = "") => `/v1/blobs/${encodeURIComponent(key)}${query ? `?${query}` : ""}`;

async function usage(handle: Handle, session: string) {
  const account = (await (await handle(get("/v1/account", session))).json()) as AccountResponse;
  return { files: account.blobBytesUsed, records: account.recordBytesUsed };
}

describe("reading data and book files count against separate ledgers", () => {
  test("a free account whose book files fill the plan still uploads event bodies", async () => {
    const { handle } = makeRelay({ maxAccountBlobBytes: 20 });
    const { session } = await login(handle, "reader@example.com");
    expect((await handle(putBytes(blobPath("bookfile:b1"), new Uint8Array(20), session))).status).toBe(200);

    // The book cap holds for files, whole or chunked…
    const book = await handle(putBytes(blobPath("bookfile:b2"), new Uint8Array(1), session));
    expect(book.status).toBe(413);
    expect(await book.json()).toEqual({ error: "account blob quota exceeded", code: "relay/blob-quota-exceeded" });
    const part = await handle(putBytes(blobPath("bookfile:b2", "part=0&parts=1"), new Uint8Array(1), session));
    expect(part.status).toBe(413);

    // …while a long note's body, whole or chunked, is reading data.
    const whole = await handle(putBytes(blobPath(BODY), new Uint8Array(30), session));
    expect(whole.status).toBe(200);
    expect(((await whole.json()) as { bytesUsed: number }).bytesUsed).toBe(30);
    for (let index = 0; index < 2; index += 1) {
      const staged = await handle(
        putBytes(blobPath(OTHER_BODY, `part=${index}&parts=2&upload=${UPLOAD}`), new Uint8Array(12), session),
      );
      expect(staged.status).toBe(200);
    }
    const committed = await handle(
      putBytes(blobPath(OTHER_BODY, `commit=1&parts=2&upload=${UPLOAD}`), new Uint8Array(0), session),
    );
    expect(committed.status).toBe(200);
    expect(await usage(handle, session)).toEqual({ files: 20, records: 30 + 24 + 5 });
  });

  test("a full reading-data ledger refuses with its own code and leaves the files alone", async () => {
    const { handle } = makeRelay({ maxAccountRecordBytes: 20 });
    const { session } = await login(handle, "reader@example.com");
    expect((await handle(putBytes(blobPath(BODY), new Uint8Array(15), session))).status).toBe(200);

    const refused = await handle(putBytes(blobPath(OTHER_BODY), new Uint8Array(15), session));
    expect(refused.status).toBe(413);
    // The wording keeps "account blob quota": clients that predate the code
    // read it as an account out of room, which is what it is.
    expect(await refused.json()).toEqual({
      error: "account blob quota for reading data exceeded",
      code: "relay/record-quota-exceeded",
    });
    const part = await handle(
      putBytes(blobPath(OTHER_BODY, `part=0&parts=2&upload=${UPLOAD}`), new Uint8Array(15), session),
    );
    expect(part.status).toBe(413);
    expect(((await part.json()) as { code: string }).code).toBe("relay/record-quota-exceeded");
    const checkpoint = await handle(putBytes(blobPath("snapshot:v72:device-a:9"), new Uint8Array(15), session));
    expect(((await checkpoint.json()) as { code: string }).code).toBe("relay/record-quota-exceeded");

    // Refusals charged nothing, and book files still have the plan's room.
    expect((await handle(putBytes(blobPath("bookfile:b1"), new Uint8Array(15), session))).status).toBe(200);
    expect(await usage(handle, session)).toEqual({ files: 15, records: 15 });
  });

  test("the reading-data ceiling rises with a paid plan and is off for staff", async () => {
    const ADMIN = "admin-secret-token";
    const { handle } = makeRelay({ adminToken: ADMIN, maxAccountRecordBytes: 20 });
    const { session } = await login(handle, "reader@example.com");
    expect((await handle(putBytes(blobPath(BODY), new Uint8Array(25), session))).status).toBe(413);
    await handle(post("/v1/admin/tier", { email: "reader@example.com", tier: "sync" }, ADMIN));
    expect((await handle(putBytes(blobPath(BODY), new Uint8Array(25), session))).status).toBe(200);
    await handle(post("/v1/admin/tier", { email: "reader@example.com", tier: "staff" }, ADMIN));
    const account = (await (await handle(get("/v1/account", session))).json()) as AccountResponse;
    expect(account.limits.maxAccountRecordBytes).toBeNull();
  });

  test("replacing, chunking, sweeping and deleting reading data keep both ledgers exact", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await handle(putBytes(blobPath("bookfile:b1"), new Uint8Array(7), session));

    // A whole body, then a larger one in its place: charged the net change.
    await handle(putBytes(blobPath(BODY), new Uint8Array(10), session));
    await handle(putBytes(blobPath(BODY), new Uint8Array(14), session));
    expect(await usage(handle, session)).toEqual({ files: 7, records: 14 });

    // Staged parts count as they land; a re-staged part replaces its predecessor.
    const stage = (index: number, size: number, upload: string) =>
      handle(putBytes(blobPath(BODY, `part=${index}&parts=2&upload=${upload}`), new Uint8Array(size), session));
    await stage(0, 8, UPLOAD);
    await stage(0, 9, UPLOAD);
    await stage(1, 6, UPLOAD);
    expect(await usage(handle, session)).toEqual({ files: 7, records: 14 + 9 + 6 });

    // Its commit swaps the whole body for a 5-byte descriptor.
    await handle(putBytes(blobPath(BODY, `commit=1&parts=2&upload=${UPLOAD}`), new Uint8Array(0), session));
    expect(await usage(handle, session)).toEqual({ files: 7, records: 9 + 6 + 5 });

    // A newer version half staged, then committed: the old version's parts are swept.
    await stage(0, 4, NEXT_UPLOAD);
    await stage(1, 3, NEXT_UPLOAD);
    expect(await usage(handle, session)).toEqual({ files: 7, records: 9 + 6 + 5 + 4 + 3 });
    await handle(putBytes(blobPath(BODY, `commit=1&parts=2&upload=${NEXT_UPLOAD}`), new Uint8Array(0), session));
    expect(await usage(handle, session)).toEqual({ files: 7, records: 4 + 3 + 5 });

    // A whole write replaces the chunked body, descriptor and parts alike.
    await handle(putBytes(blobPath(BODY), new Uint8Array(11), session));
    expect(await usage(handle, session)).toEqual({ files: 7, records: 11 });

    // An abandoned upload's parts go with the key when it is deleted.
    await stage(0, 2, UPLOAD);
    expect((await handle(del(blobPath(BODY), session))).status).toBe(204);
    expect(await usage(handle, session)).toEqual({ files: 7, records: 0 });
    expect((await handle(del(blobPath("bookfile:b1"), session))).status).toBe(204);
    expect(await usage(handle, session)).toEqual({ files: 0, records: 0 });
  });
});

describe("accounts from before the split", () => {
  /** An account holding a book, a long note's body (chunked) and a
   *  checkpoint, as a relay before the reading-data ledger counted it. */
  async function legacyAccount(config: Parameters<typeof makeRelay>[0] = {}) {
    const relay = makeRelay(config);
    const { session, accountId } = await login(relay.handle, "reader@example.com");
    await relay.handle(putBytes(blobPath("bookfile:b1"), new Uint8Array(20), session));
    await relay.handle(putBytes(blobPath(BODY), new Uint8Array(30), session));
    for (let index = 0; index < 2; index += 1) {
      await relay.handle(
        putBytes(blobPath(OTHER_BODY, `part=${index}&parts=2&upload=${UPLOAD}`), new Uint8Array(12), session),
      );
    }
    await relay.handle(putBytes(blobPath(OTHER_BODY, `commit=1&parts=2&upload=${UPLOAD}`), new Uint8Array(0), session));
    await relay.handle(putBytes(blobPath("snapshot:v72:device-a:9"), new Uint8Array(10), session));
    relay.rewindToSharedLedger(accountId);
    return { ...relay, session, accountId };
  }

  test("a new account starts split", async () => {
    const { handle, ledgerSplit } = makeRelay();
    const { accountId } = await login(handle, "reader@example.com");
    expect(ledgerSplit(accountId)).toBe(true);
  });

  test("the first request moves what the shelf holds as reading data off the files ledger", async () => {
    const { handle, session, accountId, ledgerSplit } = await legacyAccount();
    expect(ledgerSplit(accountId)).toBe(false);
    expect(await usage(handle, session)).toEqual({ files: 20, records: 30 + 24 + 5 + 10 });
    expect(ledgerSplit(accountId)).toBe(true);
    // Once only: later requests leave both ledgers where they are.
    expect(await usage(handle, session)).toEqual({ files: 20, records: 30 + 24 + 5 + 10 });
  });

  test("concurrent first requests split the account exactly once", async () => {
    const { handle, session } = await legacyAccount();
    await Promise.all([
      handle(get("/v1/account", session)),
      handle(putBytes(blobPath("bookfile:b2"), new Uint8Array(4), session)),
      handle(get("/v1/events?after=0", session)),
    ]);
    expect(await usage(handle, session)).toEqual({ files: 20 + 4, records: 30 + 24 + 5 + 10 });
  });

  test("a free account the shared counter held at its cap gets its book room back before its first upload", async () => {
    // 20 of book plus 69 of reading data read as 89 against a 50-byte cap.
    const { handle, session } = await legacyAccount({ maxAccountBlobBytes: 50 });
    const book = await handle(putBytes(blobPath("bookfile:b2"), new Uint8Array(30), session));
    expect(book.status).toBe(200);
    expect(await usage(handle, session)).toEqual({ files: 50, records: 69 });
    // Deleting reading data now refunds the ledger that holds it.
    expect((await handle(del(blobPath(BODY), session))).status).toBe(204);
    expect(await usage(handle, session)).toEqual({ files: 50, records: 39 });
  });
});
