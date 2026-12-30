import { describe, expect, test } from "bun:test";
import { ERR_SYNC_FILE_TOO_LARGE, ERR_SYNC_QUOTA, ERR_SYNC_RECORD_QUOTA, ERR_SYNC_SERVER } from "@read-aware/core";
import {
  bookRow,
  idle,
  neverSynced,
  pulling,
  sendingBetweenFiles,
  snapshot,
  unauthenticated,
  uploadingBook,
  waitingForServer,
} from "@/features/sync/components/sync.fixtures";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import {
  coversInSight,
  coversUnfolded,
  EMPTY_SHELF,
  nextShelf,
  sortBacklog,
  syncControl,
  syncMoment,
  type SyncMoment,
  type SyncOverviewFacts,
} from "./sync-overview";

const settledFacts: SyncOverviewFacts = {
  status: idle,
  backlog: { events: 0, blobs: 0 },
  backlogError: null,
  bookBacklog: [],
  bookBacklogError: null,
  overLimit: false,
};
const moment = (patch: Partial<SyncOverviewFacts>) => syncMoment({ ...settledFacts, ...patch });
const error = (lastErrorCode: string | null, patch: Partial<SyncStatusSnapshot> = {}) =>
  snapshot({ state: "error", lastErrorCode, ...patch });

const waiting = bookRow("a", "A");
const failedOnce = bookRow("b", "B", { pushState: "failed" });
const noRoom = bookRow("c", "C", { pushState: "rejected", lastError: ERR_SYNC_QUOTA });
const tooLarge = bookRow("d", "D", { pushState: "rejected", lastError: ERR_SYNC_FILE_TOO_LARGE });
const elsewhere = bookRow("e", "E", { localBytes: false, byteSize: null });

describe("the moment sync is in", () => {
  test("nothing is said until the backlog was read", () => {
    expect(moment({ bookBacklog: null })).toBeNull();
    expect(moment({ backlog: null })).toBeNull();
    expect(moment({ bookBacklog: null, status: unauthenticated })).toEqual({ kind: "paused" });
  });

  test("settled, with the books that stay out counted", () => {
    expect(moment({})).toEqual({ kind: "settled", except: 0 });
    expect(moment({ bookBacklog: [tooLarge, elsewhere] })).toEqual({ kind: "settled", except: 2 });
    expect(moment({ status: neverSynced })).toEqual({ kind: "never" });
    expect(moment({ backlog: { events: 2, blobs: 1 } })).toEqual({
      kind: "unsent",
      waiting: { events: 2, blobs: 1 },
    });
  });

  test("books going up are counted through the whole queue, also between two rounds", () => {
    const uploading = { kind: "uploading", left: 2, bytes: 36 * 1024 * 1024 } as const;
    expect(moment({ status: uploadingBook, bookBacklog: [waiting, failedOnce, elsewhere] })).toEqual(uploading);
    // The relay is idle for a moment between rounds.
    expect(moment({ bookBacklog: [waiting, failedOnce] })).toEqual(uploading);
    expect(moment({ status: sendingBetweenFiles, bookBacklog: [waiting, failedOnce] })).toEqual(uploading);
  });

  test("files that wait for the next sync are not said to be going up", () => {
    expect(moment({ bookBacklog: [failedOnce] })).toEqual({ kind: "queued", left: 1 });
    // A transport syncs only when asked.
    expect(moment({ status: snapshot({ backend: "transport" }), bookBacklog: [waiting] })).toEqual({
      kind: "queued",
      left: 1,
    });
  });

  test("a running sync without books, and one that asks again after a failure", () => {
    expect(moment({ status: pulling })).toEqual({ kind: "syncing" });
    const asking = { ...pulling, lastErrorCode: ERR_SYNC_SERVER, progress: { ...pulling.progress!, pulled: 0 } };
    expect(moment({ status: asking, bookBacklog: [waiting] })).toEqual({ kind: "connecting" });
    // The server answered: it is a sync like any other.
    expect(moment({ status: { ...pulling, lastErrorCode: ERR_SYNC_SERVER } })).toEqual({ kind: "syncing" });
  });

  test("failures: one that may pass, one that cannot, and one of a single file", () => {
    expect(moment({ status: error(ERR_SYNC_SERVER), bookBacklog: [waiting, tooLarge] })).toMatchObject({
      kind: "failing",
      left: 1,
    });
    expect(moment({ status: error(null) })).toEqual({ kind: "failing", left: 0, reason: null, resumes: null });
    expect(moment({ status: error(ERR_SYNC_RECORD_QUOTA) })).toMatchObject({ kind: "stopped", action: "see-plan" });
    expect(moment({ status: error(ERR_SYNC_FILE_TOO_LARGE), bookBacklog: [tooLarge] })).toEqual({
      kind: "settled",
      except: 1,
    });
    expect(moment({ status: error(ERR_SYNC_FILE_TOO_LARGE) })).toMatchObject({ kind: "partial" });
  });

  test("a run that waits for its server says when it goes on", () => {
    expect(moment({ status: waitingForServer, bookBacklog: [waiting] })).toEqual({
      kind: "failing",
      left: 1,
      reason: null,
      resumes: waitingForServer.waiting!,
    });
  });

  test("a relay that did not answer is asked again at a time the page can name", () => {
    const retryAt = waitingForServer.waiting!.until;
    const resumes = (code: string | null, backend: "relay" | "transport" = "relay") => {
      const now = moment({ status: error(code, { retryAt: backend === "relay" ? retryAt : null, backend }) });
      return now?.kind === "failing" ? now.resumes : undefined;
    };
    expect(resumes(ERR_SYNC_SERVER)).toEqual({ until: retryAt, code: ERR_SYNC_SERVER });
    // A failure of another kind keeps its own words; a transport waits for Sync now.
    expect(resumes(null)).toBeNull();
    expect(resumes(ERR_SYNC_SERVER, "transport")).toBeNull();
  });

  test("no room: by the account's numbers, by a refused file, by the last answer", () => {
    expect(moment({ overLimit: true })).toEqual({ kind: "full", blocked: 0 });
    expect(moment({ bookBacklog: [noRoom, tooLarge, elsewhere] })).toEqual({ kind: "full", blocked: 2 });
    expect(moment({ status: error(ERR_SYNC_QUOTA), bookBacklog: [noRoom] })).toEqual({ kind: "full", blocked: 1 });
  });

  test("a backlog that cannot be read is said, unless something louder is", () => {
    const unread = { bookBacklog: null, bookBacklogError: new Error("db"), backlog: null };
    expect(moment(unread)).toEqual({ kind: "uncounted" });
    expect(moment({ ...unread, status: pulling })).toEqual({ kind: "syncing" });
  });
});

describe("what to press", () => {
  const control = (
    now: SyncMoment | null,
    options: Partial<Parameters<typeof syncControl>[1]> = {},
  ): ReturnType<typeof syncControl> =>
    syncControl(now, { backend: "relay", moving: false, offered: false, ...options });

  test("Sync now where a sync can do something, held while one runs", () => {
    expect(control({ kind: "settled", except: 0 })).toBe("sync-now");
    expect(control({ kind: "settled", except: 0 }, { moving: true })).toBe("busy");
    expect(control({ kind: "uploading", left: 1, bytes: null })).toBeNull();
    expect(control(null)).toBeNull();
  });

  test("the fix where only a fix can", () => {
    expect(control({ kind: "paused" })).toBe("open-account");
    expect(control({ kind: "stopped", code: null, reason: "", action: "see-plan" })).toBe("see-plan");
    expect(control({ kind: "stopped", code: null, reason: "", action: null })).toBeNull();
    expect(control({ kind: "full", blocked: 1 })).toBe("see-plan");
    // The plan is offered right below.
    expect(control({ kind: "full", blocked: 1 }, { offered: true })).toBeNull();
    // A server the reader keeps can have been given room meanwhile.
    expect(control({ kind: "full", blocked: 1 }, { backend: "transport" })).toBe("sync-now");
  });

  test("a relay that retries by itself can be asked at once", () => {
    const failing: SyncMoment = { kind: "failing", left: 0, reason: null, resumes: null };
    expect(control(failing)).toBe("try-now");
    expect(control(failing, { moving: true })).toBe("busy");
    // A transport's own words name Sync now.
    expect(control(failing, { backend: "transport" })).toBe("sync-now");
  });
});

describe("the covers", () => {
  const rows = (...ids: string[]) => ids.map((id) => bookRow(id, id.toUpperCase()));
  const ids = (list: readonly { bookId: string }[]) => list.map((row) => row.bookId).join("");

  test("a book that leaves the backlog was sent; the rest keep their places", () => {
    let shelf = nextShelf(EMPTY_SHELF, rows("a", "b", "c", "d"));
    shelf = nextShelf(shelf, rows("d", "c", "a", "e"));
    expect([ids(shelf.sent), ids(shelf.queue)]).toEqual(["b", "acde"]);
    // Refused, it is not among them at all; put back, it waits again.
    shelf = nextShelf(shelf, [...rows("b", "c", "e"), { ...bookRow("d", "D"), pushState: "rejected" }]);
    expect([ids(shelf.sent), ids(shelf.queue)]).toEqual(["a", "ceb"]);
  });

  test("the queue's size counts what is known", () => {
    expect(sortBacklog([waiting, bookRow("x", "X", { byteSize: null })]).queueBytes).toBe(18 * 1024 * 1024);
    expect(sortBacklog([bookRow("x", "X", { byteSize: null })]).queueBytes).toBeNull();
  });

  test("the covers in sight: the last sent, the one on its way, those waiting, and how many more", () => {
    const sent = rows("a", "b", "c", "d", "e", "f", "g");
    const all = coversInSight({ sent, queue: rows("h", "i") }, "i", 16);
    expect([ids(all.sent), ids(all.waiting), all.more]).toEqual(["abcdefg", "ih", 0]);

    const many = coversInSight({ sent, queue: rows("h", "i", "j", "k", "l", "m", "n", "o", "p") }, "k", 8);
    expect([ids(many.sent), ids(many.waiting), many.more]).toEqual(["cdefg", "kh", 7]);

    // Every place is taken, and none more.
    for (let queued = 0; queued < 30; queued += 1) {
      const queue = Array.from({ length: queued }, (_, index) => bookRow(`q${index}`, "Q"));
      const seen = coversInSight({ sent, queue }, null, 16);
      const places = seen.sent.length + seen.waiting.length + (seen.more > 0 ? 1 : 0);
      expect(places).toBe(Math.min(16, sent.length + queued));
      expect(seen.waiting.length + seen.more).toBe(queued);
    }
  });

  test("unfolding the grid adds covers after those in sight, and a book sent then keeps its place", () => {
    const sent = rows("a", "b", "c", "d", "e", "f", "g");
    const queue = rows("h", "i", "j", "k", "l", "m", "n", "o", "p");
    const seen = coversInSight({ sent, queue }, "h", 8);
    const passed = sent.length - seen.sent.length;
    const order = ({ sent: there, waiting: here }: ReturnType<typeof coversUnfolded>) => ids([...there, ...here]);

    const all = coversUnfolded({ sent, queue }, "h", passed);
    expect(order(all)).toBe("cdefghijklmnop");
    expect(order(all)).toStartWith(ids([...seen.sent, ...seen.waiting]));
    expect(all.more).toBe(0);

    const later = nextShelf({ sent, queue }, queue.slice(1));
    expect(order(coversUnfolded(later, "i", passed))).toBe(order(all));
  });
});
