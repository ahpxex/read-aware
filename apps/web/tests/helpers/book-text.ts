/**
 * Extract a book into the in-memory text store the way the app does, and read
 * every chapter back whole, so tests can compare whole extractions.
 */
import type { ChapterMap, FoliateBook } from "../../src/features/reader/lib/foliate-engine";
import { buildChapterMap } from "../../foliate-js/src/chapter-map";
import {
  extractBookText,
  type ExtractionOptions,
  type ExtractionStore,
} from "../../src/features/library/lib/book-text-extraction";
import type {
  ChapterMeta,
  ExtractedChapter,
  NavigationItem,
  TextPiece,
  TextRun,
} from "../../src/features/library/lib/book-text-record";
import { locateInSection, sectionSources, sectionSpansOf } from "../../src/features/library/lib/book-text-layout";
import { createMemoryBookTextStorage, type BookTextStorage } from "../../src/features/library/lib/book-text-storage";

export function extractionStoreOf(storage: BookTextStorage, bookId: string): ExtractionStore {
  return {
    begin: (input) => storage.begin(bookId, input),
    putPieces: (generation, pieces) => storage.putPieces(bookId, generation, pieces),
    keepPieces: (generation, pieces) => storage.putPieces(bookId, generation, pieces),
    putOutcomes: (generation, failures, unsupported) => storage.putOutcomes(bookId, generation, failures, unsupported),
    pieceCuts: (generation, outlines) => storage.pieceCuts(bookId, generation, outlines),
    readPiece: (generation, sectionIndex) => storage.readPiece(bookId, generation, sectionIndex),
    resetChapters: (generation) => storage.resetChapters(bookId, generation),
    putChapters: (generation, chapters) => storage.putChapters(bookId, generation, chapters),
    finalize: (generation, count, outline) => storage.finalize(bookId, generation, count, outline),
  };
}

export type ExtractedText = {
  run: TextRun;
  /** Every published chapter, read back whole (empty while the run is not finalized). */
  chapters: ExtractedChapter[];
  /** The published chapter list, as readers get it. */
  metas: ChapterMeta[];
  outline: NavigationItem[] | null;
  /** Every stored section, in section order. */
  pieces: TextPiece[];
  storage: BookTextStorage;
};

/** Read back everything a run stored. */
export async function readExtracted(storage: BookTextStorage, bookId: string, run: TextRun): Promise<ExtractedText> {
  const pieces: TextPiece[] = [];
  for (let index = 0; index < run.sectionCount; index++) {
    const piece = await storage.readPiece(bookId, run.generation, index);
    if (piece) pieces.push(piece);
  }
  if (!run.finalized) return { run, chapters: [], metas: [], outline: null, pieces, storage };
  const chapters: ExtractedChapter[] = [];
  const metas = await storage.chapters(bookId, run.generation);
  for (const meta of metas) {
    const read = await storage.readChapter(bookId, run.generation, meta.index, { text: true, layout: true });
    chapters.push({
      ...(meta.title === undefined ? {} : { title: meta.title }),
      text: read!.text!,
      hrefs: [...meta.hrefs],
      layout: read!.layout!,
      sources: meta.sources.map((source) => ({ ...source })),
    });
  }
  return { run, chapters, metas, outline: await storage.outline(bookId, run.generation), pieces, storage };
}

/** Extract `book` into `storage` (a fresh in-memory one by default) and read the result back whole. */
export async function extractWhole(
  book: FoliateBook,
  options: Partial<Omit<ExtractionOptions, "store" | "chapters">> & {
    chapters?: ChapterMap;
    storage?: BookTextStorage;
  } = {},
): Promise<ExtractedText> {
  const bookId = options.bookId ?? "b";
  const storage = options.storage ?? createMemoryBookTextStorage();
  const run = await extractBookText(book, {
    bookId,
    contentVersion: options.contentVersion ?? "sha256:test",
    reset: options.reset ?? false,
    chapters: options.chapters ?? (await buildChapterMap(book)),
    signal: options.signal ?? new AbortController().signal,
    store: extractionStoreOf(storage, bookId),
    ...(options.readSection ? { readSection: options.readSection } : {}),
    ...(options.pace ? { pace: options.pace } : {}),
    progress: options.progress ?? (() => {}),
    warn: options.warn ?? (() => {}),
  });
  return readExtracted(storage, bookId, run);
}

/** Where a raw range [start, end) of a section lies in the extracted chapters, as the app locates a reader range. */
export function locateExtracted(extracted: ExtractedText, sectionIndex: number, start: number, end: number) {
  const piece = extracted.pieces.find((candidate) => candidate.sectionIndex === sectionIndex);
  if (!piece) return null;
  return locateInSection(piece.text, sectionSources(extracted.metas, sectionIndex), start, end);
}

/** The raw section ranges behind a range [start, end) of a chapter's text. */
export function spansOfExtracted(extracted: ExtractedText, chapterIndex: number, start: number, end: number) {
  const meta = extracted.metas[chapterIndex];
  if (!meta) return Promise.resolve([]);
  return sectionSpansOf(
    meta,
    async (sectionIndex) => extracted.pieces.find((piece) => piece.sectionIndex === sectionIndex)?.text ?? null,
    start,
    end,
  );
}
