import { expect, test } from "bun:test";
import type { ShelfEntry } from "@/features/library/lib/library-types";
import { placeSections, windowSections, type ShelfMetrics } from "./shelf-window";

const metrics: ShelfMetrics = { columns: 5, pitch: 100, rowGap: 20, header: 30, sectionGap: 50 };
const section = (label: string, count: number) => ({
  label,
  entries: Array.from({ length: count }, (_, index) => ({
    kind: "book",
    book: { id: `${label}-${index}` },
  })) as never as ShelfEntry[],
});

test("sections follow each other with their headers, rows and gaps", () => {
  const { sections, height } = placeSections([section("", 12), section("B", 5), section("C", 0)], metrics);
  expect(sections).toEqual([
    { top: 0, header: 0, rows: 3 },
    { top: 330, header: 30, rows: 1 },
    { top: 490, header: 30, rows: 0 },
  ]);
  expect(height).toBe(520);
});

test("only the rows that reach into the range are rendered, at their own place", () => {
  const shelf = [section("", 1_003)];
  const places = placeSections(shelf, metrics);
  expect(windowSections(shelf, places, metrics, { from: 950, to: 1_300 })).toEqual([
    { section: 0, top: 0, start: 45, end: 65, offset: 900 },
  ]);
  // The last row is short, and nothing lies below it.
  expect(windowSections(shelf, places, metrics, { from: 19_950, to: 30_000 })).toEqual([
    { section: 0, top: 0, start: 995, end: 1_003, offset: 19_900 },
  ]);
  expect(windowSections(shelf, places, metrics, { from: -500, to: 100 })[0]).toMatchObject({ start: 0, end: 5 });
});

test("thousands of small sections cost only those in range", () => {
  const shelf = Array.from({ length: 4_000 }, (_, index) => section(`Author ${index}`, 1 + (index % 7)));
  const places = placeSections(shelf, metrics);
  const range = { from: places.sections[2_000]!.top + 1, to: places.sections[2_003]!.top + 1 };
  const windows = windowSections(shelf, places, metrics, range);
  expect(windows.map(({ section: index }) => index)).toEqual([2_000, 2_001, 2_002, 2_003]);
  // Every entry of the whole shelf is in some range: nothing falls between two views.
  const seen = new Set<string>();
  for (let from = 0; from < places.height; from += 5_000)
    for (const shown of windowSections(shelf, places, metrics, { from, to: from + 5_000 }))
      for (const entry of shelf[shown.section]!.entries.slice(shown.start, shown.end))
        seen.add((entry as { book: { id: string } }).book.id);
  expect(seen.size).toBe(shelf.reduce((total, { entries }) => total + entries.length, 0));
});
