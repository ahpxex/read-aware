/**
 * Book files too large for one request travel in 8 MiB parts, and both ways
 * resume: an upload from the first part the relay lacks (it says which), a
 * download from the first part the device lacks (kept in `blob-downloads/`).
 * Here the network cuts a part, and the app is killed in the middle of one,
 * on the way up and on the way down; and a book is opened while its file is
 * still arriving.
 */
import { afterAll, afterEach, beforeAll, describe, expect as assert, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, expect } from "@ahpx/understudy";
import type { RequestMatch } from "../fault-proxy";
import { type Device, dataAndSync, expectConverged, FaultyRelay } from "../faulty-sync";
import { LARGE_BOOKS, writeLargeBook } from "../large-book";
import { syncStatus } from "../sync";
import { BOOKS, backToShelf, bookPage, closeSettings, coverOf, leaveReader } from "../ui";

/** The id of the book on `app`'s shelf with this title. */
async function bookId(app: App, title: string): Promise<string> {
  const books = await app.invoke<Array<{ id: string; title: string }>>("library_load");
  const book = books.find((candidate) => candidate.title === title);
  if (!book) throw new Error(`${title} is not in the library`);
  return book.id;
}

/** Uploads of the second part of any book's file. */
const SECOND_PART_UP: RequestMatch = { method: "PUT", path: /^\/v1\/blobs\/bookfile%3A[^?]+\?part=1&/ };

/** Requests for one part of a book's file: its upload (PUT) or its download (GET). */
function part(id: string, method: "PUT" | "GET", index: number): RequestMatch {
  return { method, path: new RegExp(`^/v1/blobs/bookfile%3A${id}\\?part=${index}(?:&|$)`) };
}

/** Imports a book file the way a reader does: Import, then the file in the open panel. */
async function importBook(app: App, file: string): Promise<void> {
  await app.standIns.queue("dialog.open", [file]);
  await app.getByRole("button", { name: "Import", exact: true }).click();
}

/** Opens a book from the shelf without waiting for its pages: they may still be arriving. */
async function startOpening(app: App, title: string): Promise<void> {
  await coverOf(app, title).click();
  await expect(app.getByRole("navigation", { name: "Primary navigation" })).toHaveCount(0, { timeout: 20_000 });
}

/** The book's pages show (its first content is attached), within `timeout`. */
async function expectPages(app: App, timeout = 60_000): Promise<void> {
  await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout });
}

describe("large book files, interrupted on the way up and down", () => {
  let net: FaultyRelay;
  let first: Device;
  let second: Device;
  let third: Device;
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-large-books-"));
  const illustrated = writeLargeBook(files, "illustrated");
  const annotated = writeLargeBook(files, "annotated");
  const ids: Record<keyof typeof LARGE_BOOKS, string> = { illustrated: "", annotated: "" };

  beforeAll(async () => {
    net = await FaultyRelay.start();
    [first, second, third] = await net.devicesOf(
      ["first", { library: [BOOKS.refactoring.file] }],
      ["second"],
      ["third"],
    );
    await first.connect("new");
    await second.connect("existing");
    await third.connect("existing");
  });
  afterAll(async () => {
    await net?.stop();
    rmSync(files, { recursive: true, force: true });
  });
  afterEach(async () => {
    for (const device of net.devices) {
      device.lane.clear();
      device.lane.offline = false;
      await leaveReader(device.app);
    }
  });

  test("an app killed while it uploads a part resumes from that part once it is back", async () => {
    // The second part never reaches the relay: the app dies while sending it.
    const held = first.lane.inject(SECOND_PART_UP, { kind: "hold", at: "request" });
    await importBook(first.app, illustrated);
    await expect(coverOf(first.app, LARGE_BOOKS.illustrated.title)).toBeVisible({ timeout: 30_000 });
    ids.illustrated = await bookId(first.app, LARGE_BOOKS.illustrated.title);
    await held.waitForHits();
    await first.crashAndRelaunch();
    held.release();

    // Back, it asks the relay what it holds and sends the rest; the other
    // devices then see the book.
    await expect(coverOf(second.app, LARGE_BOOKS.illustrated.title)).toBeVisible({ timeout: 120_000 });
    await expect(coverOf(third.app, LARGE_BOOKS.illustrated.title)).toBeVisible({ timeout: 30_000 });
    assert(first.lane.exchanges(part(ids.illustrated, "PUT", 0))).toHaveLength(1);
    assert(first.lane.exchanges(part(ids.illustrated, "PUT", 1)).length).toBe(2);
    assert(first.lane.exchanges(part(ids.illustrated, "PUT", 2))).toHaveLength(1);
  });

  test("an upload whose connection is cut midway goes on from the part that was cut", async () => {
    const cut = first.lane.inject(SECOND_PART_UP, { kind: "reset" });
    await importBook(first.app, annotated);
    await expect(coverOf(first.app, LARGE_BOOKS.annotated.title)).toBeVisible({ timeout: 30_000 });
    ids.annotated = await bookId(first.app, LARGE_BOOKS.annotated.title);
    await cut.waitForHits();
    // One file that failed does not fail the sync: the file and the book's
    // changes, which wait for it, show as waiting to be sent, and the next
    // sync sends them.
    const settings = await dataAndSync(first.app);
    await expect(syncStatus(first.app, settings)).toHaveText(/Waiting to send: \d+ changes?, 1 files?$/, {
      timeout: 30_000,
    });
    await closeSettings(first.app);
    await first.syncNow();

    await expect(coverOf(second.app, LARGE_BOOKS.annotated.title)).toBeVisible({ timeout: 60_000 });
    assert(first.lane.exchanges(part(ids.annotated, "PUT", 0))).toHaveLength(1);
    assert(first.lane.exchanges(part(ids.annotated, "PUT", 1))).toHaveLength(2);
  });

  test("a book opened while its file is still arriving opens once the file is in", async () => {
    // The file's second part is slow to come.
    second.lane.inject(part(ids.annotated, "GET", 1), { kind: "delay", ms: 5_000 });
    await startOpening(second.app, LARGE_BOOKS.annotated.title);
    // Meanwhile the reader waits for the file: no error, no other book.
    await expect(second.app.getByText("Could not open this book")).toHaveCount(0);
    await expectPages(second.app);
    await expect(second.app.getByText("Could not open this book")).toHaveCount(0);
    await backToShelf(second.app);
    assert(second.lane.exchanges(part(ids.annotated, "GET", 0))).toHaveLength(1);
  });

  test("a download whose answer stops halfway goes on from the part that stopped", async () => {
    const cut = second.lane.inject(part(ids.illustrated, "GET", 1), { kind: "truncate" });
    await startOpening(second.app, LARGE_BOOKS.illustrated.title);
    await cut.waitForHits();
    // The reader says the file could not come down and offers to try again;
    // trying again fetches only what is missing.
    const failure = second.app.getByRole("region", { name: "Could not open this book" });
    await expect(failure.getByRole("alert")).toHaveText(/the sync service could not be reached/);
    await failure.getByRole("button", { name: "Try again" }).click();
    await expectPages(second.app);
    await backToShelf(second.app);
    assert(second.lane.exchanges(part(ids.illustrated, "GET", 0))).toHaveLength(1);
    assert(second.lane.exchanges(part(ids.illustrated, "GET", 1))).toHaveLength(2);
    assert(second.lane.exchanges(part(ids.illustrated, "GET", 2))).toHaveLength(1);
  });

  test("an app killed while it downloads a part resumes from that part once it is back", async () => {
    const held = third.lane.inject(part(ids.illustrated, "GET", 1), { kind: "hold" });
    await startOpening(third.app, LARGE_BOOKS.illustrated.title);
    await held.waitForHits();
    await third.crashAndRelaunch();
    held.release();

    await startOpening(third.app, LARGE_BOOKS.illustrated.title);
    await expectPages(third.app);
    await backToShelf(third.app);
    assert(third.lane.exchanges(part(ids.illustrated, "GET", 0))).toHaveLength(1);
    assert(third.lane.exchanges(part(ids.illustrated, "GET", 1))).toHaveLength(2);

    const state = await expectConverged([first, second, third]);
    assert(state.books.map((book) => book.title).sort((a, b) => a.localeCompare(b))).toEqual([
      LARGE_BOOKS.annotated.title,
      LARGE_BOOKS.illustrated.title,
      BOOKS.refactoring.title,
    ]);
  });
});
