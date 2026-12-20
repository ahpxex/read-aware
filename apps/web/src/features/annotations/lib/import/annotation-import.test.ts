import { expect, test } from "bun:test";
import { AppError } from "@read-aware/core";
import type { BookQuoteLocations } from "@/features/library";
import type { Annotation } from "../annotation-types";
import type { ImportedAnnotationRecord } from "../annotation-db";
import { importBookAnnotations, type ImportDeps } from "./annotation-import";
import type { ImportedBook } from "./imported-annotations";

const range = (cfi: string) => ({ bookId: "dune", contentVersion: "v1", cfi });

/** The library as the import sees it: the book's text and the annotations stored. */
function library(text: Record<string, Array<{ cfi: string; text: string }>>) {
  const stored: Annotation[] = [];
  const commits: Array<{ records: ImportedAnnotationRecord[]; guarded: boolean }> = [];
  const deps: ImportDeps = {
    locate: async (_bookId, quotes) =>
      ({
        contentVersion: "v1",
        sectionIds: ["ch1.xhtml"],
        skippedSections: 0,
        results: quotes.map((quote) => ({
          incomplete: false,
          matches: (text[quote] ?? []).map((match, index) => ({
            range: range(match.cfi),
            text: match.text,
            sectionIndex: 0,
            offset: index,
          })),
        })),
      }) satisfies BookQuoteLocations,
    existing: async () => [...stored],
    captureSource: async () => async () => {},
    commit: async (records, _origin, source) => {
      commits.push({ records: [...records], guarded: !!source.beforeDispatch });
      for (const record of records)
        stored.push({
          id: String(stored.length),
          bookId: record.bookId,
          type: record.kind,
          cfiRange: record.range?.cfi ?? null,
          chapterHref: null,
          text: record.kind === "highlight" ? record.text : (record.quotedText ?? ""),
          content: record.kind === "note" ? record.body : undefined,
          createdAt: record.createdAt ?? "now",
          updatedAt: record.createdAt ?? "now",
        } as Annotation);
    },
    isTextUnavailable: (error) => (error as { code?: string }).code === "library/content-unavailable",
    warn: () => {},
  };
  return { deps, stored, commits };
}

const book: ImportedBook = {
  title: "Dune",
  authors: [],
  annotations: [
    { kind: "highlight", quote: "Fear is the mind-killer.", createdAt: "2019-02-19T11:32:33.000Z", color: "pink" },
    { kind: "note", quote: "I will face my fear.", body: "Litany" },
    { kind: "highlight", quote: "Not in this edition" },
    { kind: "note", body: "A thought on no passage" },
    { kind: "highlight", quote: "   " },
  ],
};

test("placed annotations take the book's text and range; the rest are kept unplaced; nothing is imported twice", async () => {
  const { deps, stored, commits } = library({
    "Fear is the mind-killer.": [{ cfi: "epubcfi(/6/2!/4/2,/1:0,/1:24)", text: "Fear is the mind-killer." }],
    "I will face my fear.": [{ cfi: "epubcfi(/6/2!/4/4,/1:0,/1:22)", text: "I will face my\n  fear." }],
  });
  const progress: number[] = [];
  const first = await importBookAnnotations("dune", book, deps, "user", undefined, (count) => progress.push(count));
  expect(first).toEqual({ bookId: "dune", placed: 2, unplaced: 2, duplicates: 0 });
  expect(progress).toEqual([4]);
  expect(commits[0].guarded).toBe(true);
  expect(commits[0].records).toEqual([
    {
      kind: "highlight",
      bookId: "dune",
      range: range("epubcfi(/6/2!/4/2,/1:0,/1:24)"),
      text: "Fear is the mind-killer.",
      color: "pink",
      style: "highlight",
      createdAt: "2019-02-19T11:32:33.000Z",
    },
    {
      kind: "note",
      bookId: "dune",
      range: range("epubcfi(/6/2!/4/4,/1:0,/1:22)"),
      quotedText: "I will face my\n  fear.",
      body: "Litany",
    },
    { kind: "highlight", bookId: "dune", text: "Not in this edition", color: "yellow", style: "highlight" },
    { kind: "note", bookId: "dune", body: "A thought on no passage" },
  ]);
  const again = await importBookAnnotations("dune", book, deps, "user");
  expect(again).toEqual({ bookId: "dune", placed: 0, unplaced: 0, duplicates: 4 });
  expect(stored).toHaveLength(4);
});

test("a book whose text cannot be read keeps every annotation, unplaced, and says why", async () => {
  const { deps, commits } = library({});
  deps.locate = async () => {
    throw new AppError("library/content-unavailable", "File is not on this device");
  };
  const outcome = await importBookAnnotations("dune", book, deps, "user");
  expect(outcome).toEqual({
    bookId: "dune",
    placed: 0,
    unplaced: 4,
    duplicates: 0,
    textUnavailable: "library/content-unavailable",
  });
  expect(commits[0].guarded).toBe(false);
  // Once the file is here, the same passages placed are not imported again.
  deps.locate = library({
    "Fear is the mind-killer.": [{ cfi: "epubcfi(/6/2!/4/2,/1:0,/1:24)", text: "Fear is the mind-killer." }],
    "I will face my fear.": [{ cfi: "epubcfi(/6/2!/4/4,/1:0,/1:22)", text: "I will face my\n  fear." }],
  }).deps.locate;
  expect(await importBookAnnotations("dune", book, deps, "user")).toMatchObject({
    placed: 0,
    unplaced: 0,
    duplicates: 4,
  });
});

test("any other failed read fails the book instead of importing it unplaced", async () => {
  const { deps, commits } = library({});
  deps.locate = async () => {
    throw new AppError("db/locked", "Busy");
  };
  await expect(importBookAnnotations("dune", book, deps, "user")).rejects.toMatchObject({ code: "db/locked" });
  expect(commits).toHaveLength(0);
});

test("a section left unread means no passage is proven unique", async () => {
  const { deps } = library({
    "Fear is the mind-killer.": [{ cfi: "epubcfi(/6/2!/4/2,/1:0,/1:24)", text: "Fear is the mind-killer." }],
  });
  const locate = deps.locate;
  deps.locate = async (...args) => ({ ...(await locate(...args)), skippedSections: 1 });
  expect(await importBookAnnotations("dune", book, deps, "user")).toMatchObject({ placed: 0, unplaced: 4 });
});

test("a failed write stops the book's import and reports it; cancelling is not a failure", async () => {
  const { deps } = library({});
  deps.commit = async () => {
    throw new AppError("reader/stale-location", "Source changed");
  };
  expect(await importBookAnnotations("dune", book, deps, "user")).toMatchObject({
    placed: 0,
    unplaced: 0,
    failed: "reader/stale-location",
  });
  const controller = new AbortController();
  controller.abort();
  await expect(importBookAnnotations("dune", book, deps, "user", controller.signal)).rejects.toThrow();
});
