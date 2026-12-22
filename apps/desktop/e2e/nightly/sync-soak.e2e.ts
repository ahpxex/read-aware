/**
 * A soak: three devices change their library at random for a few minutes,
 * each through a lane of the fault proxy that answers some requests with
 * 503s and 429s, cuts others before or after the relay committed them, stops
 * answers halfway and delays the rest. Devices go offline and come back, and
 * one is killed mid-run and relaunched. Then the faults stop, and every
 * device must hold the same library, its projections equal to a replay of
 * its own log, and show it on its shelf.
 *
 * Every draw (which device, which change, which fault) comes from one seed,
 * printed at the start: `READAWARE_SOAK_SEED=<seed>` replays the same
 * sequence (the timing of each device's syncs still varies). Without it, the
 * seed is the day's number, so each nightly run walks a different sequence.
 * `READAWARE_SOAK_SECONDS` sets how long the changes go on (180 by default).
 */
import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { expect } from "@ahpx/understudy";
import { type Fault, seededRandom } from "../fault-proxy";
import { bookIds, commit, type Device, expectConverged, FaultyRelay, libraryState } from "../faulty-sync";
import type { DomainDraft } from "../seams";
import { BOOKS, coverOf, escapeRegExp } from "../ui";

/** The books the soak changes, as the shelf names them, in the order of their ids below. */
const TITLES = [BOOKS.refactoring.title, BOOKS.berger.title] as const;

const SEED = Number(process.env.READAWARE_SOAK_SEED) || Math.floor(Date.now() / 86_400_000);
const SECONDS = Number(process.env.READAWARE_SOAK_SECONDS) || 180;

/** What a request may meet on the way, one in `rate` of them. */
const FAULTS: Fault[] = [
  { kind: "status", status: 503 },
  { kind: "status", status: 502 },
  { kind: "status", status: 429, retryAfterSeconds: 1 },
  { kind: "reset" },
  { kind: "lose-response" },
  { kind: "truncate" },
  { kind: "delay", ms: 1_500 },
];
const RATE = 0.25;

const TAGS = ["essays", "to reread", "work", "lent out", "favourite", "later"];
const COLORS = ["yellow", "green", "blue", "pink"];

type Random = () => number;
const pick = <T>(random: Random, items: readonly T[]): T => items[Math.floor(random() * items.length)]!;

/**
 * One change a reader could make on `device`, chosen at random among those
 * that fit what the device holds now (a note can only be edited once it is
 * there). Null when the draw finds nothing to change.
 */
async function randomChange(device: Device, random: Random, books: string[]): Promise<DomainDraft | null> {
  const state = await libraryState(device.app);
  const id = () => crypto.randomUUID();
  const notes = state.annotations.filter((row) => row.type === "note");
  const highlights = state.annotations.filter((row) => row.type === "highlight");
  const shelf = state.books.filter((book) => books.includes(book.id));
  if (shelf.length === 0) return null;
  const book = pick(random, shelf);
  const words = `${device.name} ${Math.floor(random() * 1e6)}`;
  switch (Math.floor(random() * 14)) {
    case 0:
    case 1:
      return { type: "note.created", payload: { noteId: id(), bookId: book.id, quotedText: "a passage", body: words } };
    case 2:
      return notes.length ? { type: "note.updated", payload: { noteId: pick(random, notes).id, body: words } } : null;
    case 3:
      return notes.length ? { type: "note.removed", payload: { noteId: pick(random, notes).id } } : null;
    case 4:
      return { type: "highlight.created", payload: { highlightId: id(), bookId: book.id, text: words } };
    case 5:
      return highlights.length
        ? {
            type: "highlight.recolored",
            payload: { highlightId: pick(random, highlights).id, color: pick(random, COLORS) },
          }
        : null;
    case 6:
      return highlights.length
        ? { type: "highlight.removed", payload: { highlightId: pick(random, highlights).id } }
        : null;
    case 7: {
      const fraction = Math.round(random() * 100) / 100;
      return {
        type: "bookmark.created",
        payload: {
          bookmarkId: id(),
          bookId: book.id,
          name: words,
          kind: "location",
          target: { contentVersion: "e2e", fraction },
        },
      };
    }
    case 8: {
      const bookmarks = state.bookmarks.filter((bookmark) => bookmark.bookId === book.id);
      if (!bookmarks.length) return null;
      const bookmark = pick(random, bookmarks);
      return random() < 0.5
        ? { type: "bookmark.renamed", payload: { bookmarkId: bookmark.id, bookId: book.id, name: words } }
        : { type: "bookmark.removed", payload: { bookmarkId: bookmark.id, bookId: book.id } };
    }
    case 9:
      return { type: "book.starred", payload: { bookId: book.id, starred: !book.starred } };
    case 10:
      return {
        type: "book.rated",
        payload: { bookId: book.id, rating: random() < 0.2 ? null : (1 + Math.floor(random() * 10)) / 2 },
      };
    case 11: {
      const tag = pick(random, TAGS);
      return {
        type: "book.tagsChanged",
        payload: book.tags.includes(tag) ? { bookId: book.id, remove: [tag] } : { bookId: book.id, add: [tag] },
      };
    }
    case 12:
      return state.collections.length < 4
        ? { type: "collection.created", payload: { collectionId: id(), name: words } }
        : { type: "collection.removed", payload: { collectionId: pick(random, state.collections).id } };
    default:
      return state.collections.length
        ? {
            type: "book.addedToCollection",
            payload: { bookId: book.id, collectionId: pick(random, state.collections).id },
          }
        : null;
  }
}

describe("three devices changing their library at random on a faulty network", () => {
  let net: FaultyRelay;
  let devices: Device[];
  let books: string[];

  beforeAll(async () => {
    net = await FaultyRelay.start();
    const [first, second, third] = await net.devicesOf(
      ["first", { library: [BOOKS.refactoring.file, BOOKS.berger.file] }],
      ["second"],
      ["third"],
    );
    await first!.connect("new");
    await second!.connect("existing");
    await third!.connect("existing");
    devices = [first!, second!, third!];
    books = [
      ...(await bookIds(first!.app, BOOKS.refactoring.title)),
      ...(await bookIds(first!.app, BOOKS.berger.title)),
    ];
  });
  afterAll(async () => {
    await net?.stop();
  });

  test(
    "after minutes of changes, faults, offline spells and a crash, every device holds and shows the same library",
    async () => {
      console.log(`soak seed ${SEED}, ${SECONDS} s (READAWARE_SOAK_SEED=${SEED} replays it)`);
      const random = seededRandom(SEED);
      devices.forEach((device, index) => {
        device.lane.chaos({ seed: SEED + index + 1, rate: RATE, faults: FAULTS });
      });
      const made = new Map<string, number>();
      let refused = 0;
      let offlineSpells = 0;
      const offlineUntil = new Map<Device, number>();
      const crashAt = Date.now() + SECONDS * 1_000 * (0.3 + random() * 0.4);
      let crashed: Device | null = null;
      const deadline = Date.now() + SECONDS * 1_000;

      while (Date.now() < deadline) {
        // Now and then a device loses its network for a few seconds.
        for (const device of devices) {
          const until = offlineUntil.get(device);
          if (until !== undefined && Date.now() >= until) {
            device.lane.offline = false;
            offlineUntil.delete(device);
          } else if (until === undefined && random() < 0.03) {
            device.lane.offline = true;
            offlineUntil.set(device, Date.now() + 2_000 + random() * 8_000);
            offlineSpells++;
          }
        }
        if (!crashed && Date.now() >= crashAt) {
          crashed = pick(random, devices);
          await crashed.crashAndRelaunch();
        }
        // Each device makes one change, all three at once.
        const drafts = await Promise.all(devices.map((device) => randomChange(device, random, books)));
        await Promise.all(
          devices.map(async (device, index) => {
            const draft = drafts[index];
            if (!draft) return;
            try {
              await commit(device.app, draft);
              made.set(draft.type, (made.get(draft.type) ?? 0) + 1);
            } catch (error) {
              // What the device held changed between the look and the commit:
              // a pull removed the record (or its book) the change was for.
              refused++;
              console.log(`${device.name} refused ${draft.type}: ${String(error)}`);
            }
          }),
        );
        await Bun.sleep(100 + random() * 500);
      }

      for (const device of devices) {
        device.lane.offline = false;
        device.lane.clear();
      }
      const faults = devices.map(
        (device) => `${device.name} ${device.lane.log.filter((exchange) => exchange.fault !== null).length}`,
      );
      console.log(
        `made ${[...made.values()].reduce((sum, count) => sum + count, 0)} changes (${[...made]
          .map(([type, count]) => `${type} ${count}`)
          .join(
            ", ",
          )}), ${refused} refused, ${offlineSpells} offline spells, crashed ${crashed?.name ?? "none"}, faults met: ${faults.join(", ")}`,
      );
      assert(crashed).not.toBeNull();

      const state = await expectConverged(devices, { timeout: 180_000 });
      // A change refused on a race is the exception, not the run.
      assert(refused).toBeLessThan([...made.values()].reduce((sum, count) => sum + count, 0) / 20);
      // Both books stay (no change removes one). Every device's shelf shows
      // each collection with the books filed in it, and the books in none as
      // covers, starred or not as the library says.
      assert(state.books.map((book) => book.id).sort()).toEqual([...books].sort());
      for (const device of devices) {
        for (const collection of state.collections) {
          const filed = state.books.filter((book) => book.collection === collection.name).length;
          const tile = new RegExp(`^${escapeRegExp(collection.name)} ${filed} books?(?: |$)`);
          await expect(device.app.getByRole("button", { name: tile })).toBeVisible({ timeout: 30_000 });
        }
        for (const [index, title] of TITLES.entries()) {
          const book = state.books.find((candidate) => candidate.id === books[index])!;
          const named = typeof title === "string" ? escapeRegExp(title) : title.source.replace(/^\^/, "");
          if (book.collection !== null) {
            const tile = new RegExp(`^${escapeRegExp(book.collection)} \\d+ books? .*${named}`);
            await expect(device.app.getByRole("button", { name: tile })).toBeVisible();
            continue;
          }
          await expect(coverOf(device.app, title)).toHaveCount(1);
          const star = new RegExp(`^${book.starred ? "Unstar" : "Star"} ${named}`);
          await expect(device.app.getByRole("button", { name: star })).toBeVisible();
        }
      }
    },
    (SECONDS + 420) * 1_000,
  );
});
