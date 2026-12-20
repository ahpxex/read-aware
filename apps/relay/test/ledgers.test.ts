/**
 * The account's two storage ledgers (core `syncBlobLedger`): files — book
 * files, covers, fonts — against the plan's storage, and reading data —
 * event bodies and published checkpoints — against a fair-use ceiling of its
 * own. A library that fills the free plan's files must never stop a long
 * note or chat from syncing, and every write path keeps each ledger exact.
 */
import { describe, expect, test } from "bun:test";
import { SYNC_EVENT_BODY_SEAL_ALLOWANCE, SYNC_MAX_EVENT_BODY_BYTES, type AccountResponse } from "@read-aware/core";
import { del, get, head, login, makeRelay, post, put, putBytes, sealed } from "./harness";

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

describe("reading-data provenance", () => {
  const MiB = 1024 * 1024;
  const BODY_CAP = SYNC_MAX_EVENT_BODY_BYTES + SYNC_EVENT_BODY_SEAL_ALLOWANCE;

  test("an event body's key must be the hash an event id gives", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    for (const key of ["eventbody:notes.txt", `eventbody:${"AB".repeat(32)}`, `eventbody:${"ab".repeat(31)}`]) {
      const refused = await handle(putBytes(blobPath(key), new Uint8Array(8), session));
      expect(refused.status).toBe(400);
      const staged = await handle(
        putBytes(blobPath(key, `part=0&parts=1&upload=${UPLOAD}`), new Uint8Array(8), session),
      );
      expect(staged.status).toBe(400);
    }
    expect(await usage(handle, session)).toEqual({ files: 0, records: 0 });
  });

  test("an event body holds at most the largest body a client sends, whole, staged or committed", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    // Whole: at the cap fits, one byte more is refused as too large.
    expect((await handle(putBytes(blobPath(BODY), new Uint8Array(BODY_CAP), session))).status).toBe(200);
    const whole = await handle(putBytes(blobPath(OTHER_BODY), new Uint8Array(BODY_CAP + 1), session));
    expect(whole.status).toBe(413);
    expect(((await whole.json()) as { code: string }).code).toBe("relay/blob-too-large");

    // Staged: the parts of one upload may not add up past it…
    const stage = (index: number, parts: number, size: number, upload = UPLOAD) =>
      handle(
        putBytes(blobPath(OTHER_BODY, `part=${index}&parts=${parts}&upload=${upload}`), new Uint8Array(size), session),
      );
    expect((await stage(0, 2, 12 * MiB)).status).toBe(200);
    const over = await stage(1, 2, 5 * MiB);
    expect(over.status).toBe(413);
    expect(((await over.json()) as { code: string }).code).toBe("relay/blob-too-large");
    // …while re-staging a part replaces it rather than adding to it, and
    // another upload's parts never count toward this one.
    expect((await stage(0, 2, 11 * MiB)).status).toBe(200);
    expect((await stage(0, 1, 9 * MiB, NEXT_UPLOAD)).status).toBe(200);
    expect((await stage(1, 2, 4 * MiB)).status).toBe(200);
    expect(
      (await handle(putBytes(blobPath(OTHER_BODY, `commit=1&parts=2&upload=${UPLOAD}`), new Uint8Array(0), session)))
        .status,
    ).toBe(200);

    // Committed: a run staged in place (older clients), where the count a
    // part declares can differ from the commit's, is checked again at commit.
    const THIRD = `eventbody:${"ef".repeat(32)}`;
    for (let index = 0; index < 2; index += 1) {
      const res = await handle(putBytes(blobPath(THIRD, `part=${index}&parts=2`), new Uint8Array(8 * MiB), session));
      expect(res.status).toBe(200);
    }
    // Part 2 declares a run of 1 and so passes staging on its own…
    expect((await handle(putBytes(blobPath(THIRD, "part=2&parts=1"), new Uint8Array(MiB), session))).status).toBe(200);
    // …but a commit of all three parts totals past the cap.
    const commit = await handle(putBytes(blobPath(THIRD, "commit=1&parts=3"), new Uint8Array(0), session));
    expect(commit.status).toBe(413);
    expect((await handle(get(blobPath(THIRD), session))).status).toBe(404);
  });

  test("a book file or a checkpoint has no per-object cap of this kind", async () => {
    const { handle } = makeRelay({ maxAccountBlobBytes: null });
    const { session } = await login(handle, "reader@example.com");
    for (const key of ["bookfile:b1", "snapshot:v72:device-a:9"]) {
      for (let index = 0; index < 2; index += 1) {
        const res = await handle(
          putBytes(blobPath(key, `part=${index}&parts=2&upload=${UPLOAD}`), new Uint8Array(12 * MiB), session),
        );
        expect(res.status).toBe(200);
      }
    }
  });

  describe("checkpoints", () => {
    const meta = (blobKey: string, schemaVersion: number, frontierSeq = 1) => ({
      blobKey,
      frontierSeq,
      schemaVersion,
      byteSize: 10,
      deviceId: "device-a",
    });
    async function publisher() {
      const relay = makeRelay();
      const { session } = await login(relay.handle, "reader@example.com");
      await relay.handle(post("/v1/events", { events: [sealed(), sealed()] }, session));
      const publish = async (schemaVersion: number, size = 10) => {
        const key = `snapshot:v${schemaVersion}:device-a:1`;
        await relay.handle(putBytes(blobPath(key), new Uint8Array(size), session));
        return relay.handle(put("/v1/snapshots", meta(key, schemaVersion), session));
      };
      const slot = async (schemaVersion: number) =>
        (
          (await (await relay.handle(get(`/v1/snapshots?schema=${schemaVersion}`, session))).json()) as {
            snapshot: { blobKey: string } | null;
          }
        ).snapshot;
      return { ...relay, session, publish, slot };
    }

    test("an account keeps the newest schema versions' slots; older app versions' are retired", async () => {
      const { handle, session, publish, slot } = await publisher();
      for (const schema of [70, 71, 72]) expect((await publish(schema)).status).toBe(200);
      expect(await usage(handle, session)).toEqual({ files: 0, records: 30 });

      expect((await publish(73)).status).toBe(200);
      expect(await slot(70)).toBeNull();
      expect((await handle(head(blobPath("snapshot:v70:device-a:1"), session))).status).toBe(404);
      expect(await slot(73)).not.toBeNull();
      expect(await usage(handle, session)).toEqual({ files: 0, records: 30 });

      // An app version older than every slot cannot claim one: its upload is
      // refused as stale (the client deletes it, as for any stale publish).
      const stale = await publish(69);
      expect(stale.status).toBe(409);
      expect(await slot(69)).toBeNull();
      expect(await slot(71)).not.toBeNull();
    });

    test("a checkpoint upload no publish claims is swept once it has sat past the grace period", async () => {
      const { handle, session, publish, advance } = await publisher();
      const orphan = "snapshot:v72:device-b:1";
      await handle(putBytes(blobPath(orphan), new Uint8Array(40), session));
      // A device mid-upload: staged parts of another key, still being written.
      const pending = "snapshot:v72:device-c:1";
      await handle(putBytes(blobPath(pending, `part=0&parts=2&upload=${UPLOAD}`), new Uint8Array(7), session));
      expect(await usage(handle, session)).toEqual({ files: 0, records: 47 });

      // Within the grace period nothing unclaimed is touched.
      expect((await publish(72)).status).toBe(200);
      expect((await handle(head(blobPath(orphan), session))).status).toBe(200);

      advance(30 * 60 * 1000);
      await handle(putBytes(blobPath(pending, `part=1&parts=2&upload=${UPLOAD}`), new Uint8Array(7), session));
      advance(40 * 60 * 1000);
      // 70 minutes on: the orphan is swept by the next checkpoint write, the
      // upload whose last part landed 40 minutes ago is not.
      await handle(putBytes(blobPath(pending, `commit=1&parts=2&upload=${UPLOAD}`), new Uint8Array(0), session));
      expect((await handle(head(blobPath(orphan), session))).status).toBe(404);
      expect((await handle(head(blobPath(pending), session))).status).toBe(200);
      expect((await handle(head(blobPath("snapshot:v72:device-a:1"), session))).status).toBe(200);
      expect(await usage(handle, session)).toEqual({ files: 0, records: 10 + 7 + 7 + 5 });
    });
  });
});
