/**
 * Devices that changed the same things while apart. Each scenario takes the
 * devices off the network, makes its changes on each through the app's domain
 * seam (the same commits its commands make), brings them back, and checks
 * that every device ends with the same library, by the rules the sync engine
 * documents (docs/architecture/sync-engine.md), and shows it to the reader.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { type App, expect, test } from "@ahpx/understudy";
import {
  bookIds,
  commit,
  type Device,
  expectConverged,
  FaultyRelay,
  type LibraryState,
  libraryState,
} from "../faulty-sync";
import type { DomainDraft } from "../seams";
import { BOOKS, coverOf, goTo } from "../ui";

/** Takes the devices off the network while `act` runs, then lets each sync once. */
async function apart(devices: Device[], act: () => Promise<void>): Promise<void> {
  for (const device of devices) device.lane.offline = true;
  try {
    await act();
  } finally {
    for (const device of devices) device.lane.offline = false;
  }
  for (const device of devices) await device.syncNow();
}

const newId = () => crypto.randomUUID();

/** A note on Refactoring as the reader writes one on a passage. */
const note = (noteId: string, bookId: string, body: string): DomainDraft => ({
  type: "note.created",
  payload: { noteId, bookId, quotedText: "the mechanics of refactoring", body },
});

/** Where the Notes section lists a note or highlight by its passage or body. */
const listed = (app: App, text: string) =>
  app.getByRole("region", { name: /^(All books|Refactoring)/ }).getByText(text, { exact: false });

describe("devices that changed the same things while apart", () => {
  let net: FaultyRelay;
  let first: Device;
  let second: Device;
  let third: Device;
  let devices: Device[];
  let refactoring: string;
  let berger: string;

  beforeAll(async () => {
    net = await FaultyRelay.start();
    [first, second] = await net.devicesOf(
      ["first", { library: [BOOKS.refactoring.file, BOOKS.berger.file] }],
      ["second"],
    );
    await first.connect("new");
    await second.connect("existing");
    [refactoring] = await bookIds(first.app, BOOKS.refactoring.title);
    [berger] = await bookIds(first.app, BOOKS.berger.title);
  });
  afterAll(async () => {
    await net?.stop();
  });

  test("a copy removed on a device that has not seen it merged leaves the kept book, with what was written on the copy", async () => {
    // The third device imported the same book on its own, after the first.
    third = await net.device("third", { library: [BOOKS.refactoring.file] });
    devices = [first, second, third];
    const [copy] = await bookIds(third.app, BOOKS.refactoring.title);
    const onCopy = newId();
    await commit(third.app, note(onCopy, copy!, "written on the third device's copy"));
    // It sends what it has, but hears nothing back for now: it never sees the
    // first device's record, so it never merges the two itself.
    third.lane.inject({ method: "GET", path: /^\/v1\/events\?/ }, { kind: "status", status: 503 }, { times: Infinity });
    await third.connect("existing", { awaitFirstSync: false });
    // The others receive the copy and merge it into the first device's record.
    // One record is what they show before the copy arrives as well, so it is
    // the copy's note, moved to the kept book, that says the merge is done:
    // removed before it, the copy would take its note with it.
    for (const app of [first.app, second.app])
      await expect(async () => {
        const state = await libraryState(app);
        assert(state.annotations.find((row) => row.id === onCopy)?.bookId).toBe(refactoring);
        assert(await bookIds(app, BOOKS.refactoring.title)).toEqual([refactoring]);
      }).toPass({ timeout: 60_000 });
    // The reader, on the third device, removes the copy from the shelf.
    await third.app.getByRole("button", { name: new RegExp(`^Remove ${BOOKS.refactoring.title}`) }).click();
    await third.app
      .getByRole("dialog", { name: "Remove book?" })
      .getByRole("button", { name: "Remove book", exact: true })
      .click();
    await expect(coverOf(third.app, BOOKS.refactoring.title)).toHaveCount(0);
    // Its network answers again; Sync now brings everything down.
    third.lane.clear();
    await third.syncNow();

    // The removal named a copy that no longer exists: the kept book stays,
    // the note written on the copy with it, and the third device has it back.
    const state = await expectConverged(devices);
    assert(state.books.filter((book) => book.title === BOOKS.refactoring.title).map((book) => book.id)).toEqual([
      refactoring,
    ]);
    assert(state.annotations.find((row) => row.id === onCopy)?.bookId).toBe(refactoring);
    for (const device of devices) await expect(coverOf(device.app, BOOKS.refactoring.title)).toHaveCount(1);
  });

  test("a note edited on two devices keeps the later edit, and one edited on one and removed on another is gone", async () => {
    const both = newId();
    const removed = newId();
    await commit(first.app, note(both, refactoring, "the first wording"), note(removed, refactoring, "soon gone"));
    await expectConverged(devices);

    await apart(devices, async () => {
      await commit(second.app, {
        type: "note.updated",
        payload: { noteId: both, body: "edited on the second device" },
      });
      await Bun.sleep(20);
      await commit(third.app, { type: "note.updated", payload: { noteId: both, body: "edited on the third device" } });
      await commit(first.app, { type: "note.updated", payload: { noteId: removed, body: "edited, too late" } });
      await commit(second.app, { type: "note.removed", payload: { noteId: removed } });
    });

    const state = await expectConverged(devices);
    assert(state.annotations.find((row) => row.id === both)?.content).toBe("edited on the third device");
    assert(state.annotations.find((row) => row.id === removed)).toBeUndefined();
    for (const device of devices) {
      await goTo(device.app, "Notes");
      await expect(listed(device.app, "edited on the third device")).toBeVisible();
      await expect(listed(device.app, "edited, too late")).toHaveCount(0);
      await goTo(device.app, "Library");
    }
  });

  test("a highlight recolored on one device and removed on another is gone, and a bookmark renamed and removed too", async () => {
    const highlight = newId();
    const bookmark = newId();
    await commit(
      first.app,
      { type: "highlight.created", payload: { highlightId: highlight, bookId: refactoring, text: "Zurich" } },
      {
        type: "bookmark.created",
        payload: {
          bookmarkId: bookmark,
          bookId: refactoring,
          name: "Where I stopped",
          kind: "location",
          target: { contentVersion: "e2e", fraction: 0.25 },
        },
      },
    );
    await expectConverged(devices);

    await apart(devices, async () => {
      await commit(first.app, { type: "highlight.removed", payload: { highlightId: highlight } });
      await commit(second.app, { type: "highlight.recolored", payload: { highlightId: highlight, color: "blue" } });
      await commit(third.app, {
        type: "bookmark.renamed",
        payload: { bookmarkId: bookmark, bookId: refactoring, name: "Renamed" },
      });
      await commit(first.app, { type: "bookmark.removed", payload: { bookmarkId: bookmark, bookId: refactoring } });
    });

    const state = await expectConverged(devices);
    assert(state.annotations.find((row) => row.id === highlight)).toBeUndefined();
    assert(state.bookmarks.find((row) => row.id === bookmark)).toBeUndefined();
  });

  test("a book filed in a collection another device removed stays on the shelf, in no collection", async () => {
    const essays = newId();
    await commit(first.app, { type: "collection.created", payload: { collectionId: essays, name: "Essays" } });
    await expectConverged(devices);

    await apart(devices, async () => {
      await commit(second.app, { type: "collection.removed", payload: { collectionId: essays } });
      await Bun.sleep(20);
      await commit(third.app, { type: "book.addedToCollection", payload: { bookId: berger, collectionId: essays } });
    });

    const state = await expectConverged(devices);
    assert(state.collections.map((collection) => collection.name)).not.toContain("Essays");
    assert(state.books.find((book) => book.id === berger)?.collection).toBeNull();
    for (const device of devices) await expect(coverOf(device.app, BOOKS.berger.title)).toBeVisible();
  });

  test("tags two devices added to one book while apart are all kept, past the limit one device may add", async () => {
    const tags = (from: string) => Array.from({ length: 40 }, (_, index) => `${from}-${index}`);
    await apart(devices, async () => {
      await commit(first.app, { type: "book.tagsChanged", payload: { bookId: berger, add: tags("first") } });
      await commit(second.app, { type: "book.tagsChanged", payload: { bookId: berger, add: tags("second") } });
    });

    const state = await expectConverged(devices);
    assert(state.books.find((book) => book.id === berger)?.tags).toHaveLength(80);
    // Past the limit, a device may take tags off but add none.
    const refused = await commit(third.app, {
      type: "book.tagsChanged",
      payload: { bookId: berger, add: ["one more"] },
    }).then(
      () => null,
      (error: unknown) => error,
    );
    assert(String(refused)).toMatch(/too-many-tags|at most 64 tags/);
    await commit(third.app, {
      type: "book.tagsChanged",
      payload: { bookId: berger, remove: [...tags("first"), ...tags("second")] },
    });
    const after = await expectConverged(devices);
    assert(after.books.find((book) => book.id === berger)?.tags).toEqual([]);
  });

  test("a book removed on one device while another annotates it is gone with what was written for it", async () => {
    const late = newId();
    await apart(devices, async () => {
      await commit(first.app, { type: "book.removed", payload: { bookId: berger } });
      await Bun.sleep(20);
      await commit(second.app, note(late, berger, "written for a book removed elsewhere"));
    });

    const state: LibraryState = await expectConverged(devices);
    assert(state.books.map((book) => book.id)).not.toContain(berger);
    assert(state.annotations.find((row) => row.id === late)).toBeUndefined();
    for (const device of devices) await expect(coverOf(device.app, BOOKS.berger.title)).toHaveCount(0);
  });
});
