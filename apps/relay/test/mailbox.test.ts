/**
 * The mailbox Durable Object's own contracts, below the HTTP surface: the
 * stored-event counter (what `/v1/account` and every quota check read
 * instead of scanning the table), the doorbell's ring discipline, and the
 * per-account socket cap.
 */
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  AccountMailbox,
  DOORBELL_SIGNED_OUT,
  DOORBELL_SUPERSEDED,
  MAX_DOORBELL_SOCKETS,
  doorbellEvictions,
  stubMailbox,
} from "../src/do-mailbox";
import { MailboxCore } from "../src/mailbox-core";
import { newMailboxCore, sealed, sqlOver, transactOver } from "./harness";

const AT = "2026-10-09T00:00:00.000Z";

describe("the stored-event counter", () => {
  test("tracks appends, ignores redeliveries and in-batch duplicates, and takes nothing after a wipe", () => {
    const core = newMailboxCore();
    expect(core.count()).toBe(0);
    const first = core.append([sealed("a"), sealed("b"), sealed("a")], AT);
    expect(first).toMatchObject({ appended: 2 });
    expect(core.count()).toBe(2);
    expect(core.append([sealed("a"), sealed("b")], AT)).toMatchObject({ appended: 0, seqs: { a: 1, b: 2 } });
    expect(core.count()).toBe(2);
    core.append([sealed("c")], AT);
    expect(core.count()).toBe(3);
    core.wipe();
    expect(core.count()).toBe(0);
    // The account is deleted: a push already on its way must not store events
    // nobody could ever delete.
    expect(core.append([sealed("d")], AT)).toBe("closed");
    expect(core.noteBlobDeletion("bookfile:b1", 0)).toBeNull();
    expect(core.leaseBlob("bookfile:b1", "a", 0, 1)).toBe(false);
    expect(core.count()).toBe(0);
  });

  test("a mailbox from before the counter is backfilled once, then kept exact", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
      hlc_wall_ms INTEGER NOT NULL, hlc_counter INTEGER NOT NULL, hlc_device TEXT NOT NULL,
      envelope_json TEXT NOT NULL, received_at TEXT NOT NULL)`);
    for (const id of ["old-1", "old-2", "old-3"]) {
      db.query(`INSERT INTO events (event_id, hlc_wall_ms, hlc_counter, hlc_device, envelope_json, received_at)
                VALUES (?1, 1, 1, 'd', '{}', ?2)`).run(id, AT);
    }
    const core = new MailboxCore(sqlOver(db), transactOver(db));
    core.ensureSchema();
    expect(core.count()).toBe(3);
    // A second wake-up must not re-count (or double-count) anything.
    core.ensureSchema();
    core.append([sealed("new-1")], AT);
    expect(core.count()).toBe(4);
  });

  test("a batch that fails halfway rolls back rows AND counter together", () => {
    const core = newMailboxCore();
    core.append([sealed("kept")], AT);
    const broken = { ...sealed("broken"), hlc: { wallMs: null, counter: 1, deviceId: "d" } };
    expect(() => core.append([sealed("lost"), broken as never], AT)).toThrow();
    expect(core.count()).toBe(1);
    expect(core.lookup(["kept", "lost"])).toEqual({ kept: 1 });
  });

  test("over the cap (a lapsed paid tier), redelivery still acknowledges; new events refuse", () => {
    const core = newMailboxCore();
    core.append([sealed("a"), sealed("b"), sealed("c")], AT);
    expect(core.append([sealed("a"), sealed("b")], AT, 2)).toMatchObject({ appended: 0, seqs: { a: 1, b: 2 } });
    expect(core.append([sealed("d")], AT, 2)).toBe("full");
    expect(core.count()).toBe(3);
  });
});

type FakeSocket = {
  sent: string[];
  closed: number | null;
  attachment: unknown;
  send(data: string): void;
  close(code?: number): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
};

function fakeSocket(openedAt?: number): FakeSocket {
  return {
    sent: [],
    closed: null,
    attachment: openedAt === undefined ? null : { openedAt },
    send(data) {
      this.sent.push(data);
    },
    close(code) {
      this.closed = code ?? 1000;
    },
    serializeAttachment(value) {
      this.attachment = value;
    },
    deserializeAttachment() {
      return this.attachment;
    },
  };
}

function mailboxWithSockets(sockets: FakeSocket[]) {
  const db = new Database(":memory:");
  const mailbox = new AccountMailbox({
    storage: { sql: sqlOver(db), transactionSync: (fn) => db.transaction(fn)() },
    blockConcurrencyWhile: (fn) => void fn(),
    acceptWebSocket: (ws) => sockets.push(ws as FakeSocket),
    getWebSockets: () => sockets.filter((ws) => ws.closed === null),
  });
  const append = (events: unknown[]) =>
    mailbox.fetch(
      new Request("https://mailbox/append", {
        method: "POST",
        body: JSON.stringify({ events }),
        headers: { "content-type": "application/json" },
      }),
    );
  const drop = (sessionId: string | null) =>
    mailbox.fetch(
      new Request("https://mailbox/watch/drop", {
        method: "POST",
        body: JSON.stringify({ sessionId }),
        headers: { "content-type": "application/json" },
      }),
    );
  return { append, drop };
}

function sessionSocket(sessionId: string | null): FakeSocket {
  const ws = fakeSocket(1);
  ws.attachment = { openedAt: 1, sessionId };
  return ws;
}

describe("the doorbell", () => {
  test("rings on new events only — a pure redelivery wakes nobody", async () => {
    const device = fakeSocket(1);
    const { append } = mailboxWithSockets([device]);
    expect((await append([sealed("a"), sealed("b")])).status).toBe(200);
    expect(device.sent).toEqual([JSON.stringify({ type: "changed", seq: 2 })]);
    expect((await append([sealed("a"), sealed("b")])).status).toBe(200);
    expect(device.sent).toHaveLength(1);
  });

  test("at the cap, the oldest sockets make room — ghosts never lock out a live device", () => {
    const held = Array.from({ length: MAX_DOORBELL_SOCKETS }, (_, i) => fakeSocket(1_000 + i));
    const legacy = fakeSocket(); // accepted before attachments existed
    expect(doorbellEvictions(held.slice(0, MAX_DOORBELL_SOCKETS - 1))).toEqual([]);
    expect(doorbellEvictions(held)).toEqual([held[0]]);
    expect(doorbellEvictions([...held.slice(1), legacy])).toEqual([legacy]);
    expect(doorbellEvictions([...held, fakeSocket(5_000)])).toEqual([held[0], held[1]]);
    expect(DOORBELL_SUPERSEDED).toBeGreaterThanOrEqual(4000);
  });

  test("a signed-out device's sockets close; every other device keeps ringing", async () => {
    const phone = sessionSocket("phone");
    const phoneTab = sessionSocket("phone");
    const mac = sessionSocket("mac");
    const legacy = sessionSocket(null); // opened with a ticket that named no session
    const sockets = [phone, phoneTab, mac, legacy];
    const { append, drop } = mailboxWithSockets(sockets);
    expect((await drop("phone")).status).toBe(204);
    expect([phone.closed, phoneTab.closed]).toEqual([DOORBELL_SIGNED_OUT, DOORBELL_SIGNED_OUT]);
    expect([mac.closed, legacy.closed]).toEqual([null, null]);
    expect(DOORBELL_SIGNED_OUT).not.toBe(DOORBELL_SUPERSEDED);

    expect((await append([sealed("after")])).status).toBe(200);
    expect(phone.sent).toEqual([]);
    expect(mac.sent).toEqual([JSON.stringify({ type: "changed", seq: 1 })]);
    expect(legacy.sent).toHaveLength(1);
  });

  test("a deleted account's sockets all close, whichever session opened them", async () => {
    const sockets = [sessionSocket("phone"), sessionSocket("mac"), sessionSocket(null)];
    const { drop } = mailboxWithSockets(sockets);
    expect((await drop(null)).status).toBe(204);
    expect(sockets.map((ws) => ws.closed)).toEqual([DOORBELL_SIGNED_OUT, DOORBELL_SIGNED_OUT, DOORBELL_SIGNED_OUT]);
  });
});

describe("the Worker's end of the object", () => {
  /** The adapter over an object that answers every call with `status`. */
  const answering = (status: number) =>
    stubMailbox({ fetch: async () => new Response("no such mailbox route", { status }) });

  test("a mutation the object did not perform is an error, never a quiet success", async () => {
    const mailbox = answering(404);
    // Account deletion drops the account right after the wipe.
    await expect(mailbox.wipe()).rejects.toThrow(/could not be wiped \(404\)/);
    await expect(mailbox.noteBlobDeletion("bookfile:b1")).rejects.toThrow(/404/);
    await expect(mailbox.settleBlobDeletion(1, "bookfile:b1", true)).rejects.toThrow(/404/);
    await expect(mailbox.leaseBlob("bookfile:b1", "a", 1)).rejects.toThrow(/404/);
    await expect(mailbox.releaseBlobLease("bookfile:b1", "a")).rejects.toThrow(/404/);
    await expect(mailbox.dropWatchers!("session")).rejects.toThrow(/404/);
    await expect(mailbox.append([sealed("a")], 10)).rejects.toThrow();
  });

  test("a full mailbox is an answer, not an error", async () => {
    expect(await answering(413).append([sealed("a")], 10)).toBe("full");
    expect(await answering(410).append([sealed("a")], 10)).toBe("closed");
  });
});
