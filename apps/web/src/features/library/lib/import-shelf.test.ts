import { expect, test } from "bun:test";
import { ImportShelf, KnownFiles, type ShelfLanding } from "./import-shelf";
import type { LibraryBook } from "./library-types";

const book = (id: string, fileName = `${id}.epub`, fileSize = 10) => ({ id, fileName, fileSize }) as LibraryBook;

test("a file is known by its name and size together", () => {
  const files = new KnownFiles([book("newer", "a.epub", 1), book("older", "a.epub", 1)]);
  expect(files.find("a.epub", 1)?.id).toBe("newer");
  expect(files.find("a.epub", 2)).toBeUndefined();
  expect(files.find("b.epub", 1)).toBeUndefined();
  files.add(book("landed", "b.epub", 1));
  expect(files.find("b.epub", 1)?.id).toBe("landed");
});

test("one book holds its slot at once and lands with the flush that ends its import", () => {
  const shown: ShelfLanding[] = [];
  const shelf = new ImportShelf((landing) => shown.push(landing));
  shelf.copying(book("a"));
  expect(shown).toEqual([{ landed: [], pending: book("a"), settled: 0 }]);
  shelf.settle(book("a"));
  shelf.flush();
  expect(shown.at(-1)).toEqual({ landed: [book("a")], pending: null, settled: 1 });
});

test("thousands landing at once update the shelf a few times, and none is lost", async () => {
  const shown: ShelfLanding[] = [];
  const shelf = new ImportShelf((landing) => shown.push(landing));
  for (let index = 0; index < 5_000; index += 1) {
    shelf.copying(book(`b${index}`));
    // Every tenth is a duplicate or a broken file: settled, nothing to land.
    shelf.settle(index % 10 === 0 ? undefined : book(`b${index}`));
    if (index % 1_000 === 0) await Bun.sleep(1);
  }
  shelf.flush();
  expect(shown.length).toBeLessThan(10);
  expect(shown.reduce((total, landing) => total + landing.settled, 0)).toBe(5_000);
  // Newest first, across and within updates.
  const landed = shown.toReversed().flatMap((landing) => landing.landed.map((entry) => entry.id));
  expect(landed).toHaveLength(4_500);
  expect(landed.slice(0, 2)).toEqual(["b4999", "b4998"]);
  expect(landed.at(-1)).toBe("b1");
  expect(shown.at(-1)?.pending).toBeNull();
});
