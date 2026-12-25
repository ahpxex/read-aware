/**
 * Two or three requests at the same key, their storage calls in any order.
 *
 * The shelf, D1 and an account's Durable Object are three stores without a
 * common transaction, so what a request read may be old by its next call.
 * specs/sync/*.qnt checks the protocol for every order of steps; here the
 * relay itself runs under orders fast-check picks, and shrinks one that breaks
 * a rule to the fewest changes. A request can also die between two calls: it
 * then does nothing more, as when the Worker is evicted.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { describe, expect, spyOn, test } from "bun:test";
import fc from "fast-check";
import { del, get, head, login, makeRelay, post, put, putBytes, sealed } from "./harness";

type Relay = ReturnType<typeof makeRelay>;

/** Orders tried per rule. The nightly run raises it. */
const orders = { numRuns: Number(process.env.RELAY_INTERLEAVINGS ?? 300) };

/** The storage call a request dies at, counted from its first; null: it lives. */
const death = fc.option(fc.nat({ max: 14 }), { nil: null, freq: 3 });

/**
 * Send `requests` at once and run their storage calls one at a time in the
 * order `s` picks. The status of each, or null for one that died.
 */
async function race(
  s: fc.Scheduler,
  relay: Relay,
  requests: { request: Request; diesAt?: number | null }[],
): Promise<(number | null)[]> {
  const current = new AsyncLocalStorage<{ calls: number; diesAt: number | null; die: () => void }>();
  /** Requests that have not reached their first storage call yet. */
  let arriving = requests.length;
  relay.holdStorageCalls((call) => {
    const sender = current.getStore();
    if (sender) {
      if (sender.calls === 0) arriving -= 1;
      sender.calls += 1;
      if (sender.diesAt !== null && sender.calls > sender.diesAt) {
        sender.die();
        return new Promise(() => {});
      }
    }
    return s.schedule(Promise.resolve(), call);
  });
  let open = requests.length;
  const answers = Promise.all(
    requests.map(({ request, diesAt = null }) =>
      new Promise<number | null>((resolve, reject) => {
        current.run({ calls: 0, diesAt, die: () => resolve(null) }, () => {
          relay.handle(request).then((response) => resolve(response.status), reject);
        });
      }).finally(() => {
        open -= 1;
      }),
    ),
  );
  // Choose only once every request waits at a call: the session token is
  // hashed on another thread, so a request that arrives alone would run
  // through before the next one came to its first call.
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  while (arriving > 0) await turn();
  for (;;) {
    await turn();
    if (s.count() > 0) await s.waitNext(1);
    else if (open === 0) break;
  }
  relay.holdStorageCalls(null);
  return answers;
}

const KEY = "/v1/blobs/bookfile%3Ab1";
const UPLOADS = ["a".repeat(32), "b".repeat(32)];

async function feedAfter(relay: Relay, session: string, after: number) {
  const page = await relay.handle(get(`/v1/blob-deletions?after=${after}`, session));
  return (await page.json()) as { keys: string[]; next: number };
}

/** A device whose upload was accepted never sends it again unless the feed
 *  makes it ask: the key is whole, or a deletion is (or will be) announced. */
async function acceptedUploadIsSafe(relay: Relay, reader: { session: string; accountId: string }, after: number) {
  if ((await relay.handle(head(KEY, reader.session))).status === 200) return;
  if (relay.blobDeletionNotes(reader.accountId) > 0) return;
  expect((await feedAfter(relay, reader.session, after)).keys).toEqual(["bookfile:b1"]);
}

describe("an accepted upload is on the relay, or its deletion is announced", () => {
  test("a whole upload against two deletions", async () => {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), fc.boolean(), death, death, async (s, heldBefore, dies1, dies2) => {
        const relay = makeRelay();
        const reader = await login(relay.handle, "reader@example.com");
        await relay.handle(putBytes(KEY, new Uint8Array(12), reader.session));
        if (!heldBefore) await relay.handle(del(KEY, reader.session));
        const { next } = await feedAfter(relay, reader.session, 0);
        const [uploaded] = await race(s, relay, [
          { request: putBytes(KEY, new Uint8Array(12), reader.session) },
          { request: del(`${KEY}?frontier=0`, reader.session), diesAt: dies1 },
          { request: del(KEY, reader.session), diesAt: dies2 },
        ]);
        expect(uploaded).toBe(200);
        await acceptedUploadIsSafe(relay, reader, next);
      }),
      orders,
    );
  });

  test("two chunked versions committed at once, and a deletion", async () => {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), death, death, fc.boolean(), async (s, dies1, dies2, deleting) => {
        const relay = makeRelay();
        const reader = await login(relay.handle, "reader@example.com");
        for (const upload of UPLOADS) {
          for (const part of [0, 1]) {
            const path = `${KEY}?part=${part}&parts=2&upload=${upload}`;
            expect((await relay.handle(putBytes(path, new Uint8Array(8), reader.session))).status).toBe(200);
          }
        }
        const commit = (upload: string) =>
          putBytes(`${KEY}?commit=1&parts=2&upload=${upload}`, new Uint8Array(0), reader.session);
        const statuses = await race(s, relay, [
          { request: commit(UPLOADS[0]), diesAt: dies1 },
          { request: commit(UPLOADS[1]) },
          ...(deleting ? [{ request: del(KEY, reader.session), diesAt: dies2 }] : []),
        ]);
        // Accepted, swept by the other version, or given up behind a dead one.
        const allowed: (number | null)[] = [200, 400, 503, null];
        for (const status of statuses.slice(0, 2)) expect(allowed).toContain(status);
        if (statuses.slice(0, 2).includes(200)) await acceptedUploadIsSafe(relay, reader, 0);
        if (dies1 === null) expect(statuses[1]).not.toBe(503);
      }),
      orders,
    );
  });

  test("a whole upload replacing a chunked one while another version is committed", async () => {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), async (s) => {
        const relay = makeRelay();
        const reader = await login(relay.handle, "reader@example.com");
        const stage = (part: number) =>
          relay.handle(putBytes(`${KEY}?part=${part}&parts=2&upload=${UPLOADS[0]}`, new Uint8Array(8), reader.session));
        await stage(0);
        await stage(1);
        const statuses = await race(s, relay, [
          { request: putBytes(`${KEY}?commit=1&parts=2&upload=${UPLOADS[0]}`, new Uint8Array(0), reader.session) },
          { request: putBytes(KEY, new Uint8Array(12), reader.session) },
        ]);
        expect(statuses[1]).toBe(200);
        await acceptedUploadIsSafe(relay, reader, 0);
      }),
      orders,
    );
  });
});

describe("a published checkpoint", () => {
  const snapshotKey = (device: string, frontierSeq: number) => `snapshot:v72:${device}:${frontierSeq}`;
  const publish = (device: string, frontierSeq: number, session: string) =>
    put(
      "/v1/snapshots",
      { schemaVersion: 72, blobKey: snapshotKey(device, frontierSeq), frontierSeq, byteSize: 8, deviceId: device },
      session,
    );

  test("is the most recent one accepted, and its blob is on the shelf", async () => {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), fc.boolean(), async (s, olderExists) => {
        const relay = makeRelay();
        const { session, accountId } = await login(relay.handle, "reader@example.com");
        await relay.handle(post("/v1/events", { events: [sealed(), sealed(), sealed()] }, session));
        const upload = (device: string, seq: number) =>
          relay.handle(
            putBytes(`/v1/blobs/${encodeURIComponent(snapshotKey(device, seq))}`, new Uint8Array(8), session),
          );
        if (olderExists) {
          await upload("device-c", 1);
          expect((await relay.handle(publish("device-c", 1, session))).status).toBe(200);
        }
        await upload("device-a", 2);
        await upload("device-b", 3);
        const statuses = await race(s, relay, [
          { request: publish("device-a", 2, session) },
          { request: publish("device-b", 3, session) },
        ]);
        expect(statuses[1]).toBe(200);
        expect(statuses[0] === 200 || statuses[0] === 409).toBe(true);
        const { snapshot } = (await (await relay.handle(get("/v1/snapshots?schema=72", session))).json()) as {
          snapshot: { blobKey: string };
        };
        expect(snapshot.blobKey).toBe(snapshotKey("device-b", 3));
        expect(relay.shelf(accountId).has(snapshot.blobKey)).toBe(true);
      }),
      orders,
    );
  });

  test("is refused when its upload is old enough for a sweep to be taking it", async () => {
    const relay = makeRelay();
    const { session } = await login(relay.handle, "reader@example.com");
    await relay.handle(post("/v1/events", { events: [sealed(), sealed()] }, session));
    const blob = `/v1/blobs/${encodeURIComponent(snapshotKey("device-a", 2))}`;
    await relay.handle(putBytes(blob, new Uint8Array(8), session));
    relay.advance(31 * 60_000);
    expect((await relay.handle(publish("device-a", 2, session))).status).toBe(409);
    // Uploaded again it is taken, and a repeat of that request may be late.
    await relay.handle(putBytes(blob, new Uint8Array(8), session));
    expect((await relay.handle(publish("device-a", 2, session))).status).toBe(200);
    relay.advance(31 * 60_000);
    expect((await relay.handle(publish("device-a", 2, session))).status).toBe(200);
  });
});

test("a deleted account leaves nothing behind, whatever was on its way", async () => {
  // Requests the deletion overtook fail and say so.
  using _quiet = spyOn(console, "error").mockImplementation(() => {});
  await fc.assert(
    fc.asyncProperty(fc.scheduler(), async (s) => {
      const relay = makeRelay();
      const { session, accountId } = await login(relay.handle, "reader@example.com");
      await relay.handle(post("/v1/events", { events: [sealed()] }, session));
      await relay.handle(putBytes("/v1/blobs/snapshot%3Av72%3Adevice-a%3A1", new Uint8Array(8), session));
      const stage = `${KEY}?part=0&parts=1&upload=${UPLOADS[0]}`;
      await relay.handle(putBytes(stage, new Uint8Array(8), session));
      const settled = race(s, relay, [
        { request: del("/v1/account", session) },
        { request: putBytes("/v1/blobs/cover%3Ab1", new Uint8Array(4), session) },
        { request: putBytes(`${KEY}?commit=1&parts=1&upload=${UPLOADS[0]}`, new Uint8Array(0), session) },
        { request: post("/v1/events", { events: [sealed()] }, session) },
        {
          request: put(
            "/v1/snapshots",
            {
              schemaVersion: 72,
              blobKey: "snapshot:v72:device-a:1",
              frontierSeq: 1,
              byteSize: 8,
              deviceId: "device-a",
            },
            session,
          ),
        },
      ]);
      expect((await settled)[0]).toBe(204);
      expect(relay.shelf(accountId).keys()).toEqual([]);
      expect(relay.mailboxEventRows(accountId)).toBe(0);
      expect(relay.snapshotRows(accountId)).toBe(0);
    }),
    orders,
  );
});
