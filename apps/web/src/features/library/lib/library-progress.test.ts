import { expect, test } from "bun:test";
import cases from "../../../../../../crates/store/src/storage/reading_progress_cases.json";
import { compareReadingProgress, createFinishedPatch, createProgressPatch } from "./library-progress";
import type { LibraryBook, ReaderProgress } from "./library-types";

const progress = (value: object): ReaderProgress => ({
  currentLocation: 0,
  totalLocations: 0,
  progressPercent: 0,
  cfi: null,
  href: null,
  ...value,
});

test("optimistic ordering agrees with native storage fixtures", () => {
  for (const entry of cases) {
    expect(Math.sign(compareReadingProgress(progress(entry.left), progress(entry.right))), entry.name).toBe(
      entry.order,
    );
  }
});

test("optimistic shelf progress follows the latest observation, back or forward", () => {
  const old = progress({
    currentLocation: 300,
    totalLocations: 1000,
    progressPercent: 30,
    cfi: "epubcfi(/6/2!/4/2/1:300)",
  });
  const book = { id: "book", progress: old, progressPercent: 30, readingStatus: "reading" } as LibraryBook;
  const back = createProgressPatch(book, progress({ currentLocation: 200, totalLocations: 1000, progressPercent: 20 }));
  expect(back.progress?.currentLocation).toBe(200);
  expect(back.progressPercent).toBe(20);
  expect(
    createProgressPatch(book, progress({ currentLocation: 301, totalLocations: 1000, progressPercent: 30 })).progress
      ?.currentLocation,
  ).toBe(301);
  const cleared = createProgressPatch(book, null);
  expect(cleared.progress).toBeNull();
  expect(cleared.readingStatus).toBe("unread");
});

test("a book the reader declared finished stays finished as the reader moves on", () => {
  const book = { id: "book", progress: null, progressPercent: 100, readingStatus: "finished" } as LibraryBook;
  const back = createProgressPatch(book, progress({ currentLocation: 990, totalLocations: 1000, progressPercent: 99 }));
  expect(back.progressPercent).toBe(99);
  expect(back.readingStatus).toBe("finished");
  // Without the verdict the status follows the percentage.
  const reading = { ...book, readingStatus: "reading" } as LibraryBook;
  expect(createProgressPatch(reading, progress({ progressPercent: 99 })).readingStatus).toBe("reading");
});

test("arriving at the end finishes a book, on that day; still being there after the reader said otherwise does not", () => {
  const book = { id: "book", progress: null, progressPercent: 98, readingStatus: "reading" } as LibraryBook;
  const end = progress({ currentLocation: 1000, totalLocations: 1000, progressPercent: 100 });
  const arrived = createProgressPatch(book, end, "2026-12-29T10:00:00.000Z");
  expect(arrived).toMatchObject({ readingStatus: "finished", finishedAt: "2026-12-29T10:00:00.000Z" });
  // Reading it again later keeps the day it was finished.
  const again = createProgressPatch(arrived, progress({ progressPercent: 40 }), "2026-12-30T10:00:00.000Z");
  expect(again).toMatchObject({ readingStatus: "finished", finishedAt: "2026-12-29T10:00:00.000Z" });
  // "Not finished yet", said on the last page, holds while the reader is there.
  const notYet = { ...arrived, readingStatus: "reading", finishedAt: null } as LibraryBook;
  const still = createProgressPatch(notYet, end, "2026-12-29T10:05:00.000Z");
  expect(still).toMatchObject({ readingStatus: "reading", finishedAt: null });
  const back = createProgressPatch(still, progress({ progressPercent: 97 }), "2026-12-29T10:06:00.000Z");
  expect(createProgressPatch(back, end, "2026-12-29T10:07:00.000Z")).toMatchObject({
    readingStatus: "finished",
    finishedAt: "2026-12-29T10:07:00.000Z",
  });
});

test("a reader's word on a book sets and clears its day, and saying it twice keeps the first", () => {
  const book = { progressPercent: 40, readingStatus: "reading", finishedAt: null } as LibraryBook;
  const finished = createFinishedPatch(book, true, "2026-12-29T10:00:00.000Z");
  expect(finished).toMatchObject({ readingStatus: "finished", finishedAt: "2026-12-29T10:00:00.000Z" });
  expect(createFinishedPatch(finished, true, "2026-12-30T10:00:00.000Z").finishedAt).toBe("2026-12-29T10:00:00.000Z");
  expect(createFinishedPatch(finished, false, "2026-12-30T10:00:00.000Z")).toMatchObject({
    readingStatus: "reading",
    finishedAt: null,
  });
  expect(createFinishedPatch({ ...finished, progressPercent: 0 }, false, "2026-12-30T10:00:00.000Z")).toMatchObject({
    readingStatus: "unread",
    finishedAt: null,
  });
});
