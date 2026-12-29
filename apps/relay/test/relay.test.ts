import { describe, expect, test } from "bun:test";
import { del, get, head, login, makeRelay, post, put, putBytes, sealed } from "./harness";
import { SYNC_MAX_EVENT_BYTES } from "@read-aware/core";
import { foldClientIp } from "../src/rate-limit-store";

const KEYS = {
  kdfSalt: "c2FsdA==",
  kdfParams: { algo: "argon2id", t: 2, m: 19456, p: 1 },
  keyCheck: "v1:Y2hlY2s=",
};

describe("magic-link auth", () => {
  test("request → verify issues a working session; first login has no keys", async () => {
    const { handle } = makeRelay();
    const { session, accountId, email, keys } = await login(handle, "reader@example.com");
    expect(session.length).toBeGreaterThan(20);
    expect(keys).toBeNull();
    // The email rides home with the session: the client shows WHICH account a
    // token opened before it ever asks for the encryption passphrase (the
    // login-CSRF defense — an injected token must present its own identity).
    expect(email).toBe("reader@example.com");
    const account = await handle(get("/v1/account", session));
    expect(account.status).toBe(200);
    expect(await account.json()).toMatchObject({ accountId, email: "reader@example.com" });
  });

  test("a magic token is single-use", async () => {
    const { handle } = makeRelay();
    const requested = await handle(post("/v1/auth/request", { email: "reader@example.com" }));
    const { devToken } = (await requested.json()) as { devToken: string };
    expect((await handle(post("/v1/auth/verify", { token: devToken }))).status).toBe(200);
    expect((await handle(post("/v1/auth/verify", { token: devToken }))).status).toBe(401);
  });

  test("an expired token is refused", async () => {
    const { handle, advance } = makeRelay();
    const requested = await handle(post("/v1/auth/request", { email: "reader@example.com" }));
    const { devToken } = (await requested.json()) as { devToken: string };
    advance(16 * 60 * 1000);
    expect((await handle(post("/v1/auth/verify", { token: devToken }))).status).toBe(401);
  });

  test("email case/whitespace variants land on one account", async () => {
    const { handle } = makeRelay();
    const first = await login(handle, "Reader@Example.com");
    const second = await login(handle, "  reader@example.com  ".trim());
    expect(second.accountId).toBe(first.accountId);
  });

  test("garbage tokens, bad emails, and missing sessions are rejected", async () => {
    const { handle } = makeRelay();
    expect((await handle(post("/v1/auth/request", { email: "not-an-email" }))).status).toBe(400);
    expect((await handle(post("/v1/auth/verify", { token: "nope" }))).status).toBe(401);
    expect((await handle(get("/v1/events?after=0"))).status).toBe(401);
    expect((await handle(get("/v1/events?after=0", "stolen-token"))).status).toBe(401);
  });

  test("logout revokes the session", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    expect((await handle(post("/v1/auth/logout", {}, session))).status).toBe(204);
    expect((await handle(get("/v1/account", session))).status).toBe(401);
  });
});

describe("key material", () => {
  test("publishes once, then serves every later device", async () => {
    const { handle } = makeRelay();
    const first = await login(handle, "reader@example.com");
    expect((await handle(post("/v1/account/keys", KEYS, first.session))).status).toBe(200);
    const second = await login(handle, "reader@example.com");
    expect(second.keys).toMatchObject({ kdfSalt: KEYS.kdfSalt, keyCheck: KEYS.keyCheck });
  });

  test("a second publish is refused with the canonical material", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await handle(post("/v1/account/keys", KEYS, session));
    const conflict = await handle(post("/v1/account/keys", { ...KEYS, keyCheck: "v1:b3RoZXI=" }, session));
    expect(conflict.status).toBe(409);
    const body = (await conflict.json()) as { keys: { keyCheck: string } };
    expect(body.keys.keyCheck).toBe(KEYS.keyCheck);
  });

  test("malformed key material is rejected", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    const res = await handle(
      post("/v1/account/keys", { kdfSalt: "x", kdfParams: { algo: "md5" }, keyCheck: "y" }, session),
    );
    expect(res.status).toBe(400);
  });
});

describe("the numbered mailbox", () => {
  test("push assigns dense seqs; redelivery returns the same numbers", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    const batch = [sealed("e1"), sealed("e2"), sealed("e3")];
    const first = await handle(post("/v1/events", { events: batch }, session));
    const { seqs } = (await first.json()) as { seqs: Record<string, number> };
    expect(Object.values(seqs).sort((a, b) => a - b)).toEqual([1, 2, 3]);

    // A crashed client re-pushes the same batch plus one new event.
    const second = await handle(post("/v1/events", { events: [...batch, sealed("e4")] }, session));
    const again = ((await second.json()) as { seqs: Record<string, number> }).seqs;
    expect(again.e1).toBe(seqs.e1);
    expect(again.e3).toBe(seqs.e3);
    expect(again.e4).toBe(4);
  });

  test("pull pages in seq order and reports a stable cursor", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await handle(post("/v1/events", { events: [sealed("e1"), sealed("e2"), sealed("e3")] }, session));

    const page1 = await handle(get("/v1/events?after=0&limit=2", session));
    const body1 = (await page1.json()) as { events: { id: string }[]; next: number };
    expect(body1.events.map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(body1.next).toBe(2);

    const page2 = await handle(get(`/v1/events?after=${body1.next}&limit=2`, session));
    const body2 = (await page2.json()) as { events: { id: string }[]; next: number };
    expect(body2.events.map((e) => e.id)).toEqual(["e3"]);
    // Drained: shorter than the limit, and the cursor holds still on re-poll.
    const page3 = await handle(get(`/v1/events?after=${body2.next}&limit=2`, session));
    const body3 = (await page3.json()) as { events: unknown[]; next: number };
    expect(body3.events).toEqual([]);
    expect(body3.next).toBe(body2.next);
  });

  test("a pull's cursor and page size are held to their bounds", async () => {
    const { handle } = makeRelay({ maxPullLimit: 2 });
    const { session } = await login(handle, "reader@example.com");
    await handle(post("/v1/events", { events: [sealed("e1"), sealed("e2"), sealed("e3")] }, session));
    const pulled = async (query: string) => {
      const res = await handle(get(`/v1/events${query}`, session));
      expect(res.status).toBe(200);
      return ((await res.json()) as { events: { id: string }[] }).events.map((event) => event.id);
    };
    // The deployment's page size caps what a client asks for, and stands in for what it does not.
    expect(await pulled("?after=0&limit=3")).toEqual(["e1", "e2"]);
    expect(await pulled("")).toEqual(["e1", "e2"]);
    expect(await pulled("?limit=1.5")).toEqual(["e1", "e2"]);
    expect(await pulled("?limit=0")).toEqual(["e1"]);
    expect(await pulled("?after=2&limit=-4")).toEqual(["e3"]);
    for (const after of ["-1", "1.5", "x"])
      expect((await handle(get(`/v1/events?after=${after}`, session))).status).toBe(400);
  });

  test("one account's mailbox never shows in another's pull", async () => {
    const { handle } = makeRelay();
    const a = await login(handle, "a@example.com");
    const b = await login(handle, "b@example.com");
    await handle(post("/v1/events", { events: [sealed("mine")] }, a.session));
    const page = await handle(get("/v1/events?after=0", b.session));
    expect(await page.json()).toEqual({ events: [], next: 0, seqs: [] });
  });

  test("the envelope crosses the relay byte-identical", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    const envelope = sealed("roundtrip");
    await handle(post("/v1/events", { events: [envelope] }, session));
    const page = await handle(get("/v1/events?after=0", session));
    const { events } = (await page.json()) as { events: unknown[] };
    expect(events[0]).toEqual(envelope);
  });

  test("two accounts never see each other's events", async () => {
    const { handle } = makeRelay();
    const a = await login(handle, "a@example.com");
    const b = await login(handle, "b@example.com");
    await handle(post("/v1/events", { events: [sealed("a-secret")] }, a.session));
    const page = await handle(get("/v1/events?after=0", b.session));
    const { events } = (await page.json()) as { events: unknown[] };
    expect(events).toEqual([]);
  });

  test("a reference record (envelope v2) is stored and served like any other", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    const reference = { ...sealed("big-reply"), v: 2 as const };
    const pushed = await handle(post("/v1/events", { events: [sealed(), reference] }, session));
    expect(pushed.status).toBe(200);
    const page = await handle(get("/v1/events?after=0", session));
    const { events } = (await page.json()) as { events: Array<{ id: string; v: number }> };
    expect(events.map((e) => [e.id, e.v])).toContainEqual(["big-reply", 2]);
  });

  test("the record limit is the protocol's, shared with the client", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    const at = (length: number) => {
      const event = sealed();
      return { ...event, ciphertext: "x".repeat(length - JSON.stringify({ ...event, ciphertext: "" }).length) };
    };
    expect(JSON.stringify(at(SYNC_MAX_EVENT_BYTES)).length).toBe(SYNC_MAX_EVENT_BYTES);
    expect((await handle(post("/v1/events", { events: [at(SYNC_MAX_EVENT_BYTES)] }, session))).status).toBe(200);
    const over = await handle(post("/v1/events", { events: [at(SYNC_MAX_EVENT_BYTES + 1)] }, session));
    expect(over.status).toBe(413);
    expect(await over.json()).toMatchObject({ code: "relay/event-too-large" });
  });

  test("shape and size limits hold the door", async () => {
    const { handle } = makeRelay({ maxEventBytes: 200, maxBatch: 2 });
    const { session } = await login(handle, "reader@example.com");
    const malformed = await handle(post("/v1/events", { events: [{ id: "x", v: 2 }] }, session));
    expect(malformed.status).toBe(400);
    const unknownVersion = await handle(post("/v1/events", { events: [{ ...sealed("v3"), v: 3 }] }, session));
    expect(unknownVersion.status).toBe(400);
    const oversized = await handle(
      post("/v1/events", { events: [{ ...sealed("big"), ciphertext: "x".repeat(400) }] }, session),
    );
    expect(oversized.status).toBe(413);
    const flood = await handle(post("/v1/events", { events: [sealed(), sealed(), sealed()] }, session));
    expect(flood.status).toBe(413);
  });
});

describe("blobs", () => {
  const bytes = new TextEncoder().encode("sealed book bytes");

  test("put/get/delete round trip with quota accounting", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    const put = await handle(putBytes("/v1/blobs/bookfile%3Ab1", bytes, session));
    expect(put.status).toBe(200);
    expect(((await put.json()) as { bytesUsed: number }).bytesUsed).toBe(bytes.length);

    const got = await handle(get("/v1/blobs/bookfile%3Ab1", session));
    expect([...new Uint8Array(await got.arrayBuffer())]).toEqual([...bytes]);

    expect((await handle(del("/v1/blobs/bookfile%3Ab1", session))).status).toBe(204);
    expect((await handle(get("/v1/blobs/bookfile%3Ab1", session))).status).toBe(404);
    const account = await handle(get("/v1/account", session));
    expect(((await account.json()) as { blobBytesUsed: number }).blobBytesUsed).toBe(0);
  });

  test("a chosen cover's key (book id, then the image's sha256) is a blob key like any other", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    const key = encodeURIComponent(`cover:6920915e-192d-4f22-9b3f-9b409aff80dc:${"0a".repeat(32)}`);
    expect((await handle(putBytes(`/v1/blobs/${key}`, bytes, session))).status).toBe(200);
    const got = await handle(get(`/v1/blobs/${key}`, session));
    expect([...new Uint8Array(await got.arrayBuffer())]).toEqual([...bytes]);
  });

  test("replacing a key does not double-count quota", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", bytes, session));
    const bigger = new Uint8Array(bytes.length + 5).fill(7);
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", bigger, session));
    const account = await handle(get("/v1/account", session));
    expect(((await account.json()) as { blobBytesUsed: number }).blobBytesUsed).toBe(bigger.length);
  });

  test("the account quota refuses what would overflow it", async () => {
    const { handle } = makeRelay({ maxAccountBlobBytes: 20 });
    const { session } = await login(handle, "reader@example.com");
    expect((await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(15), session))).status).toBe(200);
    const refused = await handle(putBytes("/v1/blobs/bookfile%3Ab2", new Uint8Array(15), session));
    expect(refused.status).toBe(413);
    // The refused upload must not have charged the account.
    const account = await handle(get("/v1/account", session));
    expect(((await account.json()) as { blobBytesUsed: number }).blobBytesUsed).toBe(15);
  });

  test("chunked upload: stage, commit, descriptor + parts served back", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    const part0 = new Uint8Array(40).fill(1);
    const part1 = new Uint8Array(17).fill(2);
    expect((await handle(putBytes("/v1/blobs/bookfile%3Abig?part=0&parts=2", part0, session))).status).toBe(200);
    expect((await handle(putBytes("/v1/blobs/bookfile%3Abig?part=1&parts=2", part1, session))).status).toBe(200);
    const commit = await handle(putBytes("/v1/blobs/bookfile%3Abig?commit=1&parts=2", new Uint8Array(0), session));
    expect(commit.status).toBe(200);

    // Main key answers with the 5-byte descriptor: [2][partCount u32be].
    const head = await handle(get("/v1/blobs/bookfile%3Abig", session));
    expect([...new Uint8Array(await head.arrayBuffer())]).toEqual([2, 0, 0, 0, 2]);
    const got0 = await handle(get("/v1/blobs/bookfile%3Abig?part=0", session));
    expect([...new Uint8Array(await got0.arrayBuffer())]).toEqual([...part0]);
    const got1 = await handle(get("/v1/blobs/bookfile%3Abig?part=1", session));
    expect([...new Uint8Array(await got1.arrayBuffer())]).toEqual([...part1]);

    const account = await handle(get("/v1/account", session));
    expect(((await account.json()) as { blobBytesUsed: number }).blobBytesUsed).toBe(part0.length + part1.length + 5);
  });

  test("commit refuses a run with a missing part", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await handle(putBytes("/v1/blobs/bookfile%3Abig?part=0&parts=3", new Uint8Array(8), session));
    await handle(putBytes("/v1/blobs/bookfile%3Abig?part=2&parts=3", new Uint8Array(8), session));
    const commit = await handle(putBytes("/v1/blobs/bookfile%3Abig?commit=1&parts=3", new Uint8Array(0), session));
    expect(commit.status).toBe(400);
    // The code tells the client to upload again rather than give up on the file.
    expect(await commit.json()).toMatchObject({ code: "relay/blob-parts-missing" });
    expect((await handle(get("/v1/blobs/bookfile%3Abig", session))).status).toBe(404);
  });

  test("the per-file cap governs single PUTs, not chunked uploads", async () => {
    const { handle } = makeRelay({ maxBlobBytes: 10 });
    const { session } = await login(handle, "reader@example.com");
    // 15 bytes in one request: over the per-file cap.
    expect((await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(15), session))).status).toBe(413);
    // The same 15 bytes as two staged parts: fine — only the account total governs.
    expect((await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=0&parts=2", new Uint8Array(8), session))).status).toBe(
      200,
    );
    expect((await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=1&parts=2", new Uint8Array(7), session))).status).toBe(
      200,
    );
    expect(
      (await handle(putBytes("/v1/blobs/bookfile%3Ab1?commit=1&parts=2", new Uint8Array(0), session))).status,
    ).toBe(200);
  });

  test("re-uploading with fewer parts sweeps the stale tail", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    for (let i = 0; i < 3; i += 1) {
      await handle(putBytes(`/v1/blobs/bookfile%3Ab1?part=${i}&parts=3`, new Uint8Array(10), session));
    }
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?commit=1&parts=3", new Uint8Array(0), session));
    // Second upload of a now-smaller book: one part only.
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=0&parts=1", new Uint8Array(6), session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?commit=1&parts=1", new Uint8Array(0), session));
    expect((await handle(get("/v1/blobs/bookfile%3Ab1?part=1", session))).status).toBe(404);
    const account = await handle(get("/v1/account", session));
    expect(((await account.json()) as { blobBytesUsed: number }).blobBytesUsed).toBe(6 + 5);
  });

  test("DELETE removes descriptor and parts and refunds the quota", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=0&parts=1", new Uint8Array(9), session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?commit=1&parts=1", new Uint8Array(0), session));
    expect((await handle(del("/v1/blobs/bookfile%3Ab1", session))).status).toBe(204);
    expect((await handle(get("/v1/blobs/bookfile%3Ab1", session))).status).toBe(404);
    expect((await handle(get("/v1/blobs/bookfile%3Ab1?part=0", session))).status).toBe(404);
    const account = await handle(get("/v1/account", session));
    expect(((await account.json()) as { blobBytesUsed: number }).blobBytesUsed).toBe(0);
  });

  test("staged parts respect the account quota and refusals charge nothing", async () => {
    const { handle } = makeRelay({ maxAccountBlobBytes: 20 });
    const { session } = await login(handle, "reader@example.com");
    expect((await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=0&parts=2", new Uint8Array(15), session))).status).toBe(
      200,
    );
    const refused = await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=1&parts=2", new Uint8Array(15), session));
    expect(refused.status).toBe(413);
    const account = await handle(get("/v1/account", session));
    expect(((await account.json()) as { blobBytesUsed: number }).blobBytesUsed).toBe(15);
  });

  test("accounts are isolated even under the same blob key", async () => {
    const { handle } = makeRelay();
    const a = await login(handle, "a@example.com");
    const b = await login(handle, "b@example.com");
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", bytes, a.session));
    expect((await handle(get("/v1/blobs/bookfile%3Ab1", b.session))).status).toBe(404);
  });
});

describe("chunked uploads: versions and resuming", () => {
  type Handle = (req: Request) => Promise<Response>;
  const A = "a".repeat(32);
  const B = "b".repeat(32);
  const usedBytes = async (handle: Handle, session: string) =>
    ((await (await handle(get("/v1/account", session))).json()) as { blobBytesUsed: number }).blobBytesUsed;
  const withUpload = (upload?: string) => (upload ? `&upload=${upload}` : "");
  const stage = (handle: Handle, session: string, index: number, parts: number, bytes: Uint8Array, upload?: string) =>
    handle(putBytes(`/v1/blobs/bookfile%3Ab1?part=${index}&parts=${parts}${withUpload(upload)}`, bytes, session));
  const commit = (handle: Handle, session: string, parts: number, upload?: string) =>
    handle(
      putBytes(`/v1/blobs/bookfile%3Ab1?commit=1&parts=${parts}${withUpload(upload)}`, new Uint8Array(0), session),
    );
  /** Stage every part of an upload, each filled with `fill`, and commit it. */
  const upload = async (handle: Handle, session: string, parts: number, fill: number, id?: string) => {
    for (let i = 0; i < parts; i += 1) await stage(handle, session, i, parts, new Uint8Array(8).fill(fill), id);
    return commit(handle, session, parts, id);
  };
  /** The staging status: parts from 0 the upload holds, or the HTTP status. */
  const staged = async (handle: Handle, session: string, id: string, parts: number) => {
    const res = await handle(head(`/v1/blobs/bookfile%3Ab1?upload=${id}&parts=${parts}`, session));
    return res.status === 200 ? Number(res.headers.get("x-ra-blob-staged")) : res.status;
  };
  /** The version the main object names (its BLOB_UPLOAD_HEADER), or the HTTP status. */
  const version = async (handle: Handle, session: string) => {
    const res = await handle(get("/v1/blobs/bookfile%3Ab1", session));
    return res.status === 200 ? res.headers.get("x-ra-blob-upload") : res.status;
  };
  /** A part's first byte (every test part is filled with one value), or the HTTP status. */
  const partFill = async (handle: Handle, session: string, index: number, pin?: string) => {
    const res = await handle(get(`/v1/blobs/bookfile%3Ab1?part=${index}${withUpload(pin)}`, session));
    return res.status === 200 ? new Uint8Array(await res.arrayBuffer())[0] : res.status;
  };

  test("the staging status counts the upload's own parts from part 0", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    // Nothing staged yet: 0, not 404 — the answer itself says the relay can resume.
    expect(await staged(handle, session, A, 3)).toBe(0);
    await stage(handle, session, 0, 3, new Uint8Array(8), A);
    await stage(handle, session, 1, 3, new Uint8Array(8), A);
    expect(await staged(handle, session, A, 3)).toBe(2);
    // Another upload (other content) owns none of them.
    expect(await staged(handle, session, B, 3)).toBe(0);
    await stage(handle, session, 2, 3, new Uint8Array(8), A);
    expect(await staged(handle, session, A, 3)).toBe(3);
    // Never past the part count the caller asks about.
    expect(await staged(handle, session, A, 2)).toBe(2);
    // The webview reads the headers cross-origin.
    const res = await handle(head(`/v1/blobs/bookfile%3Ab1?upload=${A}&parts=3`, session));
    expect(res.headers.get("access-control-expose-headers")).toContain("x-ra-blob-staged");
    expect(res.headers.get("access-control-expose-headers")).toContain("x-ra-blob-upload");
  });

  test("staging new content never touches the committed version, and its commit swaps versions whole", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    expect((await upload(handle, session, 2, 1, A)).status).toBe(200);
    expect(await version(handle, session)).toBe(A);
    // New content of the same part count, half staged: version A reads as before.
    await stage(handle, session, 0, 2, new Uint8Array(8).fill(2), B);
    expect([await partFill(handle, session, 0, A), await partFill(handle, session, 1, A)]).toEqual([1, 1]);
    expect([await partFill(handle, session, 0), await partFill(handle, session, 1)]).toEqual([1, 1]);
    const verified = await handle(head("/v1/blobs/bookfile%3Ab1", session));
    expect(verified.headers.get("x-ra-blob-bytes")).toBe("16");
    // A commit naming B refuses while B lacks a part.
    const early = await commit(handle, session, 2, B);
    expect(early.status).toBe(400);
    expect(await early.json()).toMatchObject({ code: "relay/blob-parts-missing" });
    expect(await version(handle, session)).toBe(A);

    await stage(handle, session, 1, 2, new Uint8Array(8).fill(2), B);
    expect((await commit(handle, session, 2, B)).status).toBe(200);
    expect(await version(handle, session)).toBe(B);
    expect([await partFill(handle, session, 0, B), await partFill(handle, session, 1, B)]).toEqual([2, 2]);
    // Version A's parts are swept with its charge.
    expect(await partFill(handle, session, 0, A)).toBe(404);
    expect(await usedBytes(handle, session)).toBe(16 + 5);
  });

  test("a download pinned to the old version gets it or a 404, never the new version's parts", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await upload(handle, session, 2, 1, A);
    // A reader reads the descriptor (version A) and part 0 ...
    const pinned = await version(handle, session);
    expect(pinned).toBe(A);
    expect(await partFill(handle, session, 0, pinned as string)).toBe(1);
    // ... while new content commits.
    await upload(handle, session, 2, 2, B);
    expect(await partFill(handle, session, 1, pinned as string)).toBe(404);
    // An unpinned read (an older client) follows the version committed now.
    expect(await partFill(handle, session, 1)).toBe(2);
  });

  test("the same content again resumes with nothing to send but the commit", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await upload(handle, session, 2, 1, A);
    expect(await staged(handle, session, B, 2)).toBe(0);
    expect(await staged(handle, session, A, 2)).toBe(2);
    expect((await commit(handle, session, 2, A)).status).toBe(200);
    expect(await partFill(handle, session, 1, A)).toBe(1);
    expect(await usedBytes(handle, session)).toBe(16 + 5);
  });

  test("an older client keeps the in-place layout, and either layout's commit supersedes the other", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await upload(handle, session, 2, 1, A);
    // An older client's upload stages in place without touching version A.
    await stage(handle, session, 0, 3, new Uint8Array(8).fill(3));
    expect(await partFill(handle, session, 0, A)).toBe(1);
    await stage(handle, session, 1, 3, new Uint8Array(8).fill(3));
    await stage(handle, session, 2, 3, new Uint8Array(8).fill(3));
    expect((await commit(handle, session, 3)).status).toBe(200);
    expect(await version(handle, session)).toBe("untagged");
    expect(await partFill(handle, session, 2, "untagged")).toBe(3);
    expect(await partFill(handle, session, 2)).toBe(3);
    expect(await partFill(handle, session, 0, A)).toBe(404);
    const descriptor = await handle(get("/v1/blobs/bookfile%3Ab1", session));
    expect([...new Uint8Array(await descriptor.arrayBuffer())]).toEqual([2, 0, 0, 0, 3]);
    expect(await usedBytes(handle, session)).toBe(24 + 5);
    // A versioned commit then sweeps the in-place parts.
    await upload(handle, session, 1, 4, B);
    expect(await partFill(handle, session, 0, "untagged")).toBe(404);
    expect(await partFill(handle, session, 0)).toBe(4);
    expect(await usedBytes(handle, session)).toBe(8 + 5);
  });

  test("a resumed upload charges each part once", async () => {
    const { handle } = makeRelay({ maxAccountBlobBytes: 40 });
    const { session } = await login(handle, "reader@example.com");
    // Interrupted after part 0 ...
    await stage(handle, session, 0, 2, new Uint8Array(15), A);
    expect(await usedBytes(handle, session)).toBe(15);
    // ... resumed at part 1: 15 + 15 + the 5-byte descriptor, nothing twice.
    expect(await staged(handle, session, A, 2)).toBe(1);
    expect((await stage(handle, session, 1, 2, new Uint8Array(15), A)).status).toBe(200);
    expect((await commit(handle, session, 2, A)).status).toBe(200);
    expect(await usedBytes(handle, session)).toBe(35);
    // A part sent again replaces its own bytes in the ledger.
    expect((await stage(handle, session, 0, 2, new Uint8Array(15), A)).status).toBe(200);
    expect(await usedBytes(handle, session)).toBe(35);
  });

  test("an abandoned upload is swept by the key's next commit, whole write or deletion", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await stage(handle, session, 0, 3, new Uint8Array(8), A);
    await stage(handle, session, 1, 3, new Uint8Array(8), A);
    // Another upload commits: the abandoned one's parts go with its charge.
    await upload(handle, session, 1, 2, B);
    expect(await staged(handle, session, A, 3)).toBe(0);
    expect(await usedBytes(handle, session)).toBe(8 + 5);
    // A whole-blob write replaces every version's parts.
    await stage(handle, session, 0, 3, new Uint8Array(8), A);
    expect((await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(6), session))).status).toBe(200);
    expect(await partFill(handle, session, 0, B)).toBe(404);
    expect(await staged(handle, session, A, 3)).toBe(0);
    expect(await usedBytes(handle, session)).toBe(6);
    // Deletion takes the committed version and anything staged.
    await upload(handle, session, 2, 1, B);
    await stage(handle, session, 0, 3, new Uint8Array(8), A);
    await stage(handle, session, 0, 3, new Uint8Array(8));
    expect((await handle(del("/v1/blobs/bookfile%3Ab1", session))).status).toBe(204);
    expect(await version(handle, session)).toBe(404);
    expect(await staged(handle, session, A, 3)).toBe(0);
    expect(await partFill(handle, session, 0, "untagged")).toBe(404);
    expect(await usedBytes(handle, session)).toBe(0);
  });

  test("a deletion counts a key that holds only staged parts as held", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await stage(handle, session, 0, 2, new Uint8Array(8), A);
    expect((await handle(del("/v1/blobs/bookfile%3Ab1", session))).status).toBe(204);
    const feed = await handle(get("/v1/blob-deletions?after=0", session));
    expect(((await feed.json()) as { keys: string[] }).keys).toEqual(["bookfile:b1"]);
  });

  test("a malformed upload id or part count is refused, and only a read may pin the untagged version", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    expect((await stage(handle, session, 0, 1, new Uint8Array(8), "short")).status).toBe(400);
    expect((await stage(handle, session, 0, 1, new Uint8Array(8), "untagged")).status).toBe(400);
    expect(await staged(handle, session, "has/slash".padEnd(20, "x"), 1)).toBe(400);
    expect((await handle(head(`/v1/blobs/bookfile%3Ab1?upload=${A}`, session))).status).toBe(400);
    expect((await handle(head(`/v1/blobs/bookfile%3Ab1?upload=${A}&parts=0`, session))).status).toBe(400);
  });
});

describe("blob replacement never costs the stored copy", () => {
  type Handle = (req: Request) => Promise<Response>;
  const usedBytes = async (handle: Handle, session: string) =>
    ((await (await handle(get("/v1/account", session))).json()) as { blobBytesUsed: number }).blobBytesUsed;
  const stored = async (handle: Handle, path: string, session: string) => {
    const res = await handle(get(path, session));
    return res.status === 200 ? [...new Uint8Array(await res.arrayBuffer())] : res.status;
  };

  test("an over-quota replacement keeps the old blob and the ledger intact", async () => {
    const { handle } = makeRelay({ maxAccountBlobBytes: 20 });
    const { session } = await login(handle, "reader@example.com");
    const original = new Uint8Array(10).fill(1);
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", original, session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab2", new Uint8Array(5), session));

    // 16 replacing 10 nets +6 → 21 > 20.
    const refused = await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(16).fill(2), session));
    expect(refused.status).toBe(413);
    expect(await refused.json()).toEqual({
      error: "account blob quota exceeded",
      code: "relay/blob-quota-exceeded",
    });
    expect(await stored(handle, "/v1/blobs/bookfile%3Ab1", session)).toEqual([...original]);
    expect(await usedBytes(handle, session)).toBe(15);
  });

  test("an admitted replacement charges only the net change, growing or shrinking", async () => {
    const { handle } = makeRelay({ maxAccountBlobBytes: 20 });
    const { session } = await login(handle, "reader@example.com");
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(10), session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab2", new Uint8Array(5), session));

    // 15 replacing 10: gross 30 would overflow, net 20 fits exactly.
    const grown = await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(15).fill(3), session));
    expect(grown.status).toBe(200);
    expect(((await grown.json()) as { bytesUsed: number }).bytesUsed).toBe(20);
    expect(await stored(handle, "/v1/blobs/bookfile%3Ab1", session)).toEqual(new Array(15).fill(3));

    const shrunk = await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(4), session));
    expect(((await shrunk.json()) as { bytesUsed: number }).bytesUsed).toBe(9);
    // A same-size overwrite moves nothing and reports the standing total.
    const same = await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(4).fill(9), session));
    expect(((await same.json()) as { bytesUsed: number }).bytesUsed).toBe(9);
    expect(await usedBytes(handle, session)).toBe(9);
  });

  test("an account over a lowered quota may still shrink a blob, never grow one", async () => {
    const ADMIN = "admin-secret-token";
    const { handle, advance } = makeRelay({ adminToken: ADMIN, maxAccountBlobBytes: 20 });
    const { session } = await login(handle, "reader@example.com");
    const day = 24 * 60 * 60 * 1000;
    await handle(
      post("/v1/admin/tier", { email: "reader@example.com", tier: "pro", expiresAtMs: 1_755_000_000_000 + day }, ADMIN),
    );
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(30).fill(1), session));
    advance(2 * day); // back to free: 30 stored against a 20-byte quota

    const grown = await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(31), session));
    expect(grown.status).toBe(413);
    expect(await stored(handle, "/v1/blobs/bookfile%3Ab1", session)).toEqual(new Array(30).fill(1));
    expect(await usedBytes(handle, session)).toBe(30);

    const shrunk = await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(25), session));
    expect(shrunk.status).toBe(200);
    expect(await usedBytes(handle, session)).toBe(25);
  });

  test("a whole blob replacing a chunked one counts the parts it supersedes", async () => {
    const { handle } = makeRelay({ maxAccountBlobBytes: 25 });
    const { session } = await login(handle, "reader@example.com");
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=0&parts=2", new Uint8Array(8), session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=1&parts=2", new Uint8Array(8), session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?commit=1&parts=2", new Uint8Array(0), session));
    expect(await usedBytes(handle, session)).toBe(21);

    // 20 bytes replace descriptor (5) + parts (16): net −1, admitted.
    const replaced = await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(20).fill(4), session));
    expect(replaced.status).toBe(200);
    expect(((await replaced.json()) as { bytesUsed: number }).bytesUsed).toBe(20);
    expect(await stored(handle, "/v1/blobs/bookfile%3Ab1?part=0", session)).toBe(404);
    expect(await stored(handle, "/v1/blobs/bookfile%3Ab1?part=1", session)).toBe(404);

    // Refused the other way round: the chunked blob survives whole.
    await handle(putBytes("/v1/blobs/bookfile%3Ab2?part=0&parts=1", new Uint8Array(3), session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab2?commit=1&parts=1", new Uint8Array(0), session));
    expect(await usedBytes(handle, session)).toBe(28);
    const refused = await handle(putBytes("/v1/blobs/bookfile%3Ab2", new Uint8Array(9), session));
    expect(refused.status).toBe(413);
    expect(await stored(handle, "/v1/blobs/bookfile%3Ab2", session)).toEqual([2, 0, 0, 0, 1]);
    expect(await stored(handle, "/v1/blobs/bookfile%3Ab2?part=0", session)).toEqual([0, 0, 0]);
    expect(await usedBytes(handle, session)).toBe(28);
  });

  test("a re-staged part is charged by net size; over quota, the old part stays", async () => {
    const { handle } = makeRelay({ maxAccountBlobBytes: 20 });
    const { session } = await login(handle, "reader@example.com");
    const path = "/v1/blobs/bookfile%3Ab1?part=0&parts=1";
    await handle(putBytes(path, new Uint8Array(12).fill(1), session));

    const restaged = await handle(putBytes(path, new Uint8Array(15).fill(2), session));
    expect(restaged.status).toBe(200);
    expect(((await restaged.json()) as { bytesUsed: number }).bytesUsed).toBe(15);

    const refused = await handle(putBytes(path, new Uint8Array(21).fill(3), session));
    expect(refused.status).toBe(413);
    expect(((await refused.json()) as { code: string }).code).toBe("relay/blob-quota-exceeded");
    expect(await stored(handle, "/v1/blobs/bookfile%3Ab1?part=0", session)).toEqual(new Array(15).fill(2));
    expect(await usedBytes(handle, session)).toBe(15);
  });

  test("a commit replaces a whole blob and sweeps the stale tail, net of both", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(30), session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=0&parts=1", new Uint8Array(10), session));
    const committed = await handle(putBytes("/v1/blobs/bookfile%3Ab1?commit=1&parts=1", new Uint8Array(0), session));
    expect(((await committed.json()) as { bytesUsed: number }).bytesUsed).toBe(10 + 5);

    // A longer upload's tail, then a shorter commit over the same key.
    for (let i = 0; i < 3; i += 1) {
      const path = `/v1/blobs/bookfile%3Ab1?part=${i}&parts=3`;
      await handle(putBytes(path, new Uint8Array(7), session));
    }
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?commit=1&parts=3", new Uint8Array(0), session));
    expect(await usedBytes(handle, session)).toBe(21 + 5);
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=0&parts=1", new Uint8Array(4), session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?commit=1&parts=1", new Uint8Array(0), session));
    expect(await stored(handle, "/v1/blobs/bookfile%3Ab1", session)).toEqual([2, 0, 0, 0, 1]);
    expect(await stored(handle, "/v1/blobs/bookfile%3Ab1?part=1", session)).toBe(404);
    expect(await stored(handle, "/v1/blobs/bookfile%3Ab1?part=2", session)).toBe(404);
    expect(await usedBytes(handle, session)).toBe(4 + 5);
  });

  test("a commit is not refused by the quota its staged parts already passed", async () => {
    const { handle } = makeRelay({ maxAccountBlobBytes: 20 });
    const { session } = await login(handle, "reader@example.com");
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=0&parts=2", new Uint8Array(10), session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=1&parts=2", new Uint8Array(10), session));
    const committed = await handle(putBytes("/v1/blobs/bookfile%3Ab1?commit=1&parts=2", new Uint8Array(0), session));
    expect(committed.status).toBe(200);
    expect(await usedBytes(handle, session)).toBe(25);
  });

  test("a failed put keeps the old object and releases its reservation", async () => {
    const { handle, failBlobPuts } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    const original = new Uint8Array(10).fill(1);
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", original, session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=0&parts=1", new Uint8Array(6), session));
    expect(await usedBytes(handle, session)).toBe(16);

    failBlobPuts((key) => key.startsWith("bookfile:b1"));
    for (const path of ["/v1/blobs/bookfile%3Ab1", "/v1/blobs/bookfile%3Ab1?part=0&parts=1"]) {
      const failed = await handle(putBytes(path, new Uint8Array(40).fill(9), session));
      expect(failed.status).toBe(500);
      expect(failed.headers.get("access-control-allow-origin")).toBe("*");
      expect(((await failed.json()) as { code: string }).code).toBe("relay/internal");
    }
    failBlobPuts(null);

    expect(await stored(handle, "/v1/blobs/bookfile%3Ab1", session)).toEqual([...original]);
    expect(await stored(handle, "/v1/blobs/bookfile%3Ab1?part=0", session)).toEqual(new Array(6).fill(0));
    expect(await usedBytes(handle, session)).toBe(16);
  });
});

describe("error bodies", () => {
  test("every refusal carries CORS, its wording, and a stable code", async () => {
    const { handle } = makeRelay();
    const denied = await handle(get("/v1/account"));
    expect(denied.status).toBe(401);
    expect(denied.headers.get("access-control-allow-origin")).toBe("*");
    expect(await denied.json()).toEqual({
      error: "authentication required",
      code: "relay/unauthorized",
    });
    const { session } = await login(handle, "reader@example.com");
    const missing = await handle(get("/v1/nowhere", session));
    expect(((await missing.json()) as { code: string }).code).toBe("relay/not-found");
  });

  test("each 413 names which limit refused it", async () => {
    const { handle } = makeRelay({ maxBlobBytes: 10, maxAccountBlobBytes: 30 });
    const { session } = await login(handle, "reader@example.com");
    const codeOf = async (req: Request) => {
      const res = await handle(req);
      expect(res.status).toBe(413);
      return ((await res.json()) as { code: string }).code;
    };
    expect(await codeOf(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(11), session))).toBe("relay/blob-too-large");
    expect(
      await codeOf(putBytes("/v1/blobs/bookfile%3Ab1?part=0&parts=1", new Uint8Array(12 * 1024 * 1024 + 1), session)),
    ).toBe("relay/blob-part-too-large");
    await handle(putBytes("/v1/blobs/bookfile%3Ab1?part=0&parts=1", new Uint8Array(25), session));
    expect(await codeOf(putBytes("/v1/blobs/bookfile%3Ab2?part=0&parts=1", new Uint8Array(6), session))).toBe(
      "relay/blob-quota-exceeded",
    );
  });

  test("malformed percent-encoding in a blob key is a 400, not a crash", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    const res = await handle(get("/v1/blobs/bookfile%3A%E0%A4%A", session));
    expect(res.status).toBe(400);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(((await res.json()) as { code: string }).code).toBe("relay/bad-request");
  });
});

describe("account deletion", () => {
  test("wipes mailbox, blobs, and sessions; a fresh login starts clean", async () => {
    const { handle, blobKeys, mailboxEventRows, watchDrops } = makeRelay();
    const first = await login(handle, "reader@example.com");
    await handle(post("/v1/account/keys", KEYS, first.session));
    await handle(post("/v1/events", { events: [sealed("e1")] }, first.session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(8), first.session));
    expect([mailboxEventRows(first.accountId), await blobKeys(first.accountId)]).toEqual([1, ["bookfile:b1"]]);

    expect((await handle(del("/v1/account", first.session))).status).toBe(204);
    expect((await handle(get("/v1/account", first.session))).status).toBe(401);
    // Nothing of the account outlives it in storage no request can reach anymore.
    expect([mailboxEventRows(first.accountId), await blobKeys(first.accountId)]).toEqual([0, []]);
    // Every device's doorbell closes, so each asks again and hears that it is signed out.
    expect(watchDrops).toEqual([null]);

    const rejoined = await login(handle, "reader@example.com");
    expect(rejoined.accountId).not.toBe(first.accountId);
    expect(rejoined.keys).toBeNull();
    const page = await handle(get("/v1/events?after=0", rejoined.session));
    expect(((await page.json()) as { events: unknown[] }).events).toEqual([]);
  });
});

describe("cors", () => {
  test("preflight succeeds and every response carries the allow-origin header", async () => {
    const { handle } = makeRelay();
    const preflight = await handle(new Request("https://relay.test/v1/events", { method: "OPTIONS" }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");

    const { session } = await login(handle, "reader@example.com");
    const ok = await handle(get("/v1/account", session));
    expect(ok.headers.get("access-control-allow-origin")).toBe("*");
    const denied = await handle(get("/v1/account"));
    expect(denied.headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("the event quota (the operator's bill guard)", () => {
  test("refuses atomically at the cap, while redelivery of known events still succeeds", async () => {
    const { handle } = makeRelay({ maxAccountEvents: 2 });
    const { session } = await login(handle, "reader@example.com");
    const batch = [sealed("e1"), sealed("e2")];
    expect((await handle(post("/v1/events", { events: batch }, session))).status).toBe(200);

    // The cap is reached: one more NEW event is refused...
    const refused = await handle(post("/v1/events", { events: [sealed("e3")] }, session));
    expect(refused.status).toBe(413);
    // ...atomically — a mixed batch appends nothing, not half.
    const mixed = await handle(post("/v1/events", { events: [sealed("e4"), sealed("e5")] }, session));
    expect(mixed.status).toBe(413);
    const page = await handle(get("/v1/events?after=0", session));
    const { events } = (await page.json()) as { events: { id: string }[] };
    expect(events.map((e) => e.id)).toEqual(["e1", "e2"]);

    // A crashed client re-pushing what the relay already holds is NOT new
    // usage and must not be locked out of its acknowledgements.
    const redelivered = await handle(post("/v1/events", { events: batch }, session));
    expect(redelivered.status).toBe(200);
  });
});

describe("the per-account request budget", () => {
  test("over budget an account gets 429 + Retry-After; other accounts and the next window are unaffected", async () => {
    const { handle, advance, limitAccountRequests } = makeRelay();
    const reader = await login(handle, "reader@example.com");
    const other = await login(handle, "other@example.com");
    limitAccountRequests(3);
    for (let i = 0; i < 3; i += 1) {
      expect((await handle(get("/v1/events?after=0", reader.session))).status).toBe(200);
    }
    const refused = await handle(post("/v1/events", { events: [sealed()] }, reader.session));
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    // The webview reads it cross-origin: unexposed, it would see no header
    // and wait out its own back-off (ten minutes) instead of a minute.
    expect(refused.headers.get("access-control-expose-headers")).toContain("retry-after");
    expect(((await refused.json()) as { code: string }).code).toBe("relay/rate-limited");
    expect((await handle(get("/v1/account", other.session))).status).toBe(200);

    advance(60_000);
    const next = await handle(get("/v1/events?after=0", reader.session));
    expect(next.status).toBe(200);
    // The refused push never reached the mailbox.
    expect(((await next.json()) as { events: unknown[] }).events).toHaveLength(0);
  });

  test("unauthenticated requests never spend an account's budget", async () => {
    const { handle, limitAccountRequests } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    limitAccountRequests(1);
    for (let i = 0; i < 5; i += 1) {
      expect((await handle(get("/v1/events?after=0", "not-a-session"))).status).toBe(401);
    }
    expect((await handle(get("/v1/events?after=0", session))).status).toBe(200);
  });
});

describe("diagnostic reports", () => {
  const bundle = { logs: [{ name: "readaware.log", text: "boot start" }] };
  const report = (extra: Record<string, unknown> = {}, ip?: string) =>
    new Request("https://relay.test/v1/report", {
      method: "POST",
      body: JSON.stringify({ appVersion: "0.3.0", platform: "macos", bundle, ...extra }),
      headers: ip ? { "cf-connecting-ip": ip } : {},
    });

  test("a valid report is stored: payload bytes + a receipt id", async () => {
    const { handle, reportPayloads } = makeRelay();
    const response = await handle(report());
    expect(response.status).toBe(200);
    const { reportId } = (await response.json()) as { reportId: string };
    expect(reportId.length).toBeGreaterThan(10);
    const stored = reportPayloads.get(reportId);
    expect(stored).toBeDefined();
    expect(JSON.parse(new TextDecoder().decode(stored))).toMatchObject({
      appVersion: "0.3.0",
      platform: "macos",
    });
  });

  test("malformed reports are refused", async () => {
    const { handle } = makeRelay();
    expect((await handle(report({ appVersion: undefined }))).status).toBe(400);
    expect((await handle(report({ platform: 42 }))).status).toBe(400);
    expect((await handle(report({ bundle: "not an object" }))).status).toBe(400);
    const notJson = new Request("https://relay.test/v1/report", { method: "POST", body: "{" });
    expect((await handle(notJson)).status).toBe(400);
  });

  test("an oversized report is refused before parsing", async () => {
    const { handle } = makeRelay({ maxReportBytes: 200 });
    expect((await handle(report({ bundle: { pad: "x".repeat(400) } }))).status).toBe(413);
  });

  test("per-IP throttle: the day cap refuses, a new day and another IP do not", async () => {
    const { handle, advance } = makeRelay({ maxReportsPerIpPerDay: 2 });
    expect((await handle(report({}, "203.0.113.9"))).status).toBe(200);
    expect((await handle(report({}, "203.0.113.9"))).status).toBe(200);
    expect((await handle(report({}, "203.0.113.9"))).status).toBe(429);
    expect((await handle(report({}, "203.0.113.10"))).status).toBe(200);
    advance(24 * 60 * 60 * 1000 + 1);
    expect((await handle(report({}, "203.0.113.9"))).status).toBe(200);
  });
});

describe("unauthenticated throttles (docs/architecture/sync-engine.md)", () => {
  const ask = (handle: (req: Request) => Promise<Response>, email: string) =>
    handle(post("/v1/auth/request", { email }));

  test("the mail guard: over the per-email cap the request 429s, other inboxes are unaffected", async () => {
    const { handle } = makeRelay({ echoMagicToken: false, authMailPerEmailPer15Min: 2 }, {}, {}, null, {
      send: async () => {},
    });
    expect((await ask(handle, "reader@example.com")).status).toBe(200);
    expect((await ask(handle, "reader@example.com")).status).toBe(200);
    expect((await ask(handle, "reader@example.com")).status).toBe(429);
    expect((await ask(handle, "other@example.com")).status).toBe(200);
  });

  test("the mail guard resets with the window", async () => {
    const { handle, advance } = makeRelay({ echoMagicToken: false, authMailPerEmailPer15Min: 1 }, {}, {}, null, {
      send: async () => {},
    });
    expect((await ask(handle, "reader@example.com")).status).toBe(200);
    expect((await ask(handle, "reader@example.com")).status).toBe(429);
    advance(16 * 60 * 1000);
    expect((await ask(handle, "reader@example.com")).status).toBe(200);
  });

  test("the per-IP cap bounds echo mode too, and a new hour clears it", async () => {
    const { handle, advance } = makeRelay({ authRequestPerIpPerHour: 2 });
    expect((await ask(handle, "reader@example.com")).status).toBe(200);
    expect((await ask(handle, "reader@example.com")).status).toBe(200);
    expect((await ask(handle, "reader@example.com")).status).toBe(429);
    advance(61 * 60 * 1000);
    expect((await ask(handle, "reader@example.com")).status).toBe(200);
  });

  test("a blocked IP cannot allocate fresh per-email windows", async () => {
    const { handle, rateWindowRows } = makeRelay(
      {
        echoMagicToken: false,
        authRequestPerIpPerHour: 1,
        authMailPerEmailPer15Min: 10,
      },
      {},
      {},
      null,
      { send: async () => {} },
    );
    expect((await ask(handle, "first@example.com")).status).toBe(200);
    expect(rateWindowRows("auth-mail")).toBe(1);

    expect((await ask(handle, "second@example.com")).status).toBe(429);
    expect((await ask(handle, "third@example.com")).status).toBe(429);
    expect(rateWindowRows("auth-mail")).toBe(1);
  });

  test("client IPs fold for throttling: v4 passes through, v6 collapses to /64", () => {
    expect(foldClientIp("203.0.113.7")).toBe("203.0.113.7");
    expect(foldClientIp("::ffff:203.0.113.7")).toBe("203.0.113.7");
    const rotated = [
      "2001:db8:85a3:1234:5678:8a2e:370:7334",
      "2001:db8:85a3:1234:ffff::1",
      "2001:0db8:85a3:1234:0000:0000:0000:0001",
    ].map(foldClientIp);
    expect(new Set(rotated).size).toBe(1);
    expect(rotated[0]).toBe("2001:0db8:85a3:1234:/64");
    // A different /64 stays a different subject.
    expect(foldClientIp("2001:db8:85a3:9999::1")).not.toBe(rotated[0]);
  });
});

describe("verification without re-upload (the `unverified` bookkeeping)", () => {
  test("a pull page carries every event's seq, parallel to the events", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await handle(post("/v1/events", { events: [sealed("e1"), sealed("e2"), sealed("e3")] }, session));
    const page = await handle(get("/v1/events?after=1&limit=5", session));
    const body = (await page.json()) as { events: { id: string }[]; next: number; seqs: number[] };
    expect(body.events.map((e) => e.id)).toEqual(["e2", "e3"]);
    expect(body.seqs).toEqual([2, 3]);
    expect(body.next).toBe(3);
  });

  test("/v1/events/have answers with seqs for known ids only", async () => {
    const { handle } = makeRelay({ maxHaveIds: 3 });
    const { session } = await login(handle, "reader@example.com");
    await handle(post("/v1/events", { events: [sealed("e1"), sealed("e2")] }, session));
    const answer = await handle(post("/v1/events/have", { ids: ["e2", "nope", "e1"] }, session));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ seqs: { e1: 1, e2: 2 } });
    // Shape and size limits, and account isolation.
    expect((await handle(post("/v1/events/have", { ids: "e1" }, session))).status).toBe(400);
    expect((await handle(post("/v1/events/have", { ids: [""] }, session))).status).toBe(400);
    expect((await handle(post("/v1/events/have", { ids: ["a", "b", "c", "d"] }, session))).status).toBe(413);
    const other = await login(handle, "other@example.com");
    const foreign = await handle(post("/v1/events/have", { ids: ["e1"] }, other.session));
    expect(await foreign.json()).toEqual({ seqs: {} });
  });

  test("HEAD reports sealed bytes and part count for whole and chunked blobs", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    expect((await handle(head("/v1/blobs/bookfile%3Ab1", session))).status).toBe(404);
    await handle(putBytes("/v1/blobs/bookfile%3Ab1", new Uint8Array(1_000), session));
    const whole = await handle(head("/v1/blobs/bookfile%3Ab1", session));
    expect(whole.status).toBe(200);
    expect(whole.headers.get("x-ra-blob-bytes")).toBe("1000");
    expect(whole.headers.get("x-ra-blob-parts")).toBe("0");

    // Chunked: two staged parts + commit → bytes = sum of parts, parts = 2.
    await handle(putBytes("/v1/blobs/bookfile%3Ab2?part=0&parts=2", new Uint8Array(300), session));
    // Half-staged: no descriptor yet → absent.
    expect((await handle(head("/v1/blobs/bookfile%3Ab2", session))).status).toBe(404);
    await handle(putBytes("/v1/blobs/bookfile%3Ab2?part=1&parts=2", new Uint8Array(200), session));
    await handle(putBytes("/v1/blobs/bookfile%3Ab2?commit=1&parts=2", new Uint8Array(0), session));
    const chunked = await handle(head("/v1/blobs/bookfile%3Ab2", session));
    expect(chunked.status).toBe(200);
    expect(chunked.headers.get("x-ra-blob-bytes")).toBe("500");
    expect(chunked.headers.get("x-ra-blob-parts")).toBe("2");
    // Never crosses accounts.
    const other = await login(handle, "other@example.com");
    expect((await handle(head("/v1/blobs/bookfile%3Ab1", other.session))).status).toBe(404);
  });
});

describe("snapshots (published projection checkpoints)", () => {
  const meta = (blobKey: string, frontierSeq: number, schemaVersion = 26) => ({
    blobKey,
    frontierSeq,
    schemaVersion,
    byteSize: 4096,
    deviceId: "device-a",
  });

  test("publish requires the blob on the shelf and a frontier the mailbox reached", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    expect(
      ((await (await handle(get("/v1/snapshots?schema=26", session))).json()) as { snapshot: unknown }).snapshot,
    ).toBeNull();
    await handle(post("/v1/events", { events: [sealed("e1"), sealed("e2")] }, session));
    // Blob not uploaded yet.
    expect((await handle(put("/v1/snapshots", meta("snapshot:v26:device-a:1", 2), session))).status).toBe(409);
    await handle(putBytes("/v1/blobs/snapshot%3Av26%3Adevice-a%3A1", new Uint8Array(64), session));
    // Frontier past the mailbox.
    expect((await handle(put("/v1/snapshots", meta("snapshot:v26:device-a:1", 3), session))).status).toBe(409);
    // Not a snapshot key.
    expect((await handle(put("/v1/snapshots", meta("bookfile:b1", 2), session))).status).toBe(400);
    const published = await handle(put("/v1/snapshots", meta("snapshot:v26:device-a:1", 2), session));
    expect(published.status).toBe(200);
    const fetched = await handle(get("/v1/snapshots?schema=26", session));
    const { snapshot } = (await fetched.json()) as { snapshot: Record<string, unknown> };
    expect(snapshot).toMatchObject({ blobKey: "snapshot:v26:device-a:1", frontierSeq: 2, schemaVersion: 26 });
    expect(typeof snapshot.createdAt).toBe("string");
    // Another schema version is a separate slot.
    expect(
      ((await (await handle(get("/v1/snapshots?schema=27", session))).json()) as { snapshot: unknown }).snapshot,
    ).toBeNull();
  });

  test("a fresher publish replaces the row and reclaims the old blob's quota; a staler one is refused", async () => {
    const { handle } = makeRelay();
    const { session } = await login(handle, "reader@example.com");
    await handle(post("/v1/events", { events: [sealed("e1"), sealed("e2"), sealed("e3")] }, session));
    await handle(putBytes("/v1/blobs/snapshot%3Av26%3Adevice-a%3A1", new Uint8Array(100), session));
    await handle(put("/v1/snapshots", meta("snapshot:v26:device-a:1", 1), session));
    type Usage = { blobBytesUsed: number; recordBytesUsed: number };
    // A checkpoint is reading data: it never takes room from the book files.
    const before = (await (await handle(get("/v1/account", session))).json()) as Usage;
    expect(before).toMatchObject({ blobBytesUsed: 0, recordBytesUsed: 100 });

    await handle(putBytes("/v1/blobs/snapshot%3Av26%3Adevice-b%3A3", new Uint8Array(150), session));
    // Staler than what is published (frontier 1 ≥ ... no: 3 > 1, so accepted); first try a stale one.
    await handle(putBytes("/v1/blobs/snapshot%3Av26%3Adevice-c%3A0", new Uint8Array(10), session));
    expect(
      (await handle(put("/v1/snapshots", { ...meta("snapshot:v26:device-c:0", 1), deviceId: "device-c" }, session)))
        .status,
    ).toBe(409);
    const fresher = await handle(
      put("/v1/snapshots", { ...meta("snapshot:v26:device-b:3", 3), deviceId: "device-b" }, session),
    );
    expect(fresher.status).toBe(200);
    // The superseded blob is gone and its bytes refunded.
    expect((await handle(head("/v1/blobs/snapshot%3Av26%3Adevice-a%3A1", session))).status).toBe(404);
    const after = (await (await handle(get("/v1/account", session))).json()) as Usage;
    expect(after).toMatchObject({ blobBytesUsed: 0, recordBytesUsed: 150 + 10 });
    const { snapshot } = (await (await handle(get("/v1/snapshots?schema=26", session))).json()) as {
      snapshot: { blobKey: string };
    };
    expect(snapshot.blobKey).toBe("snapshot:v26:device-b:3");
  });

  test("account deletion drops the snapshot row with everything else", async () => {
    const { handle } = makeRelay();
    const first = await login(handle, "reader@example.com");
    await handle(post("/v1/events", { events: [sealed("e1")] }, first.session));
    await handle(putBytes("/v1/blobs/snapshot%3Av26%3Adevice-a%3A1", new Uint8Array(8), first.session));
    await handle(put("/v1/snapshots", meta("snapshot:v26:device-a:1", 1), first.session));
    expect((await handle(del("/v1/account", first.session))).status).toBe(204);
    const rejoined = await login(handle, "reader@example.com");
    const { snapshot } = (await (await handle(get("/v1/snapshots?schema=26", rejoined.session))).json()) as {
      snapshot: unknown;
    };
    expect(snapshot).toBeNull();
  });
});
