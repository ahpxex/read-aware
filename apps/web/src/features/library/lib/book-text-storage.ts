/**
 * Where a book's derived text is kept: section by section while it is
 * extracted, chapter by chapter once cut, published whole (crates/store
 * book_text.rs). Readers take what they need — the chapter list, one chapter,
 * one section, a search — and name the generation they read; a rebuild in
 * between makes the read fail as stale rather than mix two texts.
 *
 * Texts cross the IPC seam in bounded parts (a section or chapter can run to
 * megabytes, and an Android WebView message must stay small); this module
 * splits and joins them, so its callers deal in whole texts.
 */
import {
  AppError,
  searchChapters,
  type ChapterHit,
  type ChapterLayout,
  type ShelfTextSearchResult,
} from "@read-aware/core";
import { invoke } from "@/platform/ipc";
import type { SectionOutline } from "@/features/reader/runtime";
import {
  parseNavigation,
  parsePieceCuts,
  parsePieceLayout,
  parseSectionOutline,
  parseStoredLayout,
  sourcesValid,
  type ChapterMeta,
  type ExtractedChapter,
  type NavigationItem,
  type PieceCuts,
  type PieceCutsRow,
  type PieceLayout,
  type TextFailure,
  type TextPiece,
  type TextRun,
} from "./book-text-record";

export type BookTextSearchInput = { queries: string[]; limit: number; throughChapterIndex?: number };
/** A search of many books' stored texts at once; all of them when `bookIds` is null. */
export type ShelfTextSearchInput = {
  queries: string[];
  limit: number;
  bookIds: readonly string[] | null;
  /** What each plugin book now holds; the native store knows only the versions of files. */
  virtualVersions: Record<string, string>;
};
/**
 * The sections an in-book search reads from `from` on (see
 * book_text_prefilter.rs): the query folded per locale (`foldSearchQuery`),
 * the sections searched as ascending `[start, end)` ranges (all when null),
 * and how many candidates to find.
 */
export type SearchCandidatesInput = {
  needles: { locale: string; text: string }[];
  scope: [number, number][] | null;
  from: number;
  want: number;
};
/** Candidates in order; every section in scope before `through` not listed lacks the query. */
export type SearchCandidates = { sections: number[]; through: number; textSeen: boolean };

export interface BookTextStorage {
  /** The stored run, or null when nothing was extracted. */
  state(bookId: string): Promise<TextRun | null>;
  /**
   * Start or resume a run. The same source, sections and required sections
   * resume (read sections kept, failures retried); anything else, or `reset`,
   * starts a new generation from nothing. A finalized compatible run is returned as is.
   */
  begin(
    bookId: string,
    input: { contentVersion: string; sectionCount: number; required: number[]; reset: boolean },
  ): Promise<{ run: TextRun; done: number[] }>;
  putPieces(bookId: string, generation: string, pieces: TextPiece[]): Promise<void>;
  putOutcomes(bookId: string, generation: string, failures: TextFailure[], unsupported: number[]): Promise<void>;
  pieceCuts(bookId: string, generation: string, outlines: boolean): Promise<PieceCutsRow[]>;
  readPiece(bookId: string, generation: string, sectionIndex: number): Promise<TextPiece | null>;
  resetChapters(bookId: string, generation: string): Promise<void>;
  putChapters(
    bookId: string,
    generation: string,
    chapters: { index: number; chapter: ExtractedChapter }[],
  ): Promise<void>;
  finalize(
    bookId: string,
    generation: string,
    chapterCount: number,
    outline: NavigationItem[] | null,
  ): Promise<TextRun>;
  chapters(bookId: string, generation: string): Promise<ChapterMeta[]>;
  readChapter(
    bookId: string,
    generation: string,
    index: number,
    want: { text: boolean; layout: boolean },
  ): Promise<{ text?: string; layout?: ChapterLayout } | null>;
  outline(bookId: string, generation: string): Promise<NavigationItem[] | null>;
  search(bookId: string, generation: string, input: BookTextSearchInput, signal?: AbortSignal): Promise<ChapterHit[]>;
  /** Search the current text of every book, or of those named, the most recently opened first. */
  searchShelf(input: ShelfTextSearchInput, signal?: AbortSignal): Promise<ShelfTextSearchResult>;
  /** The locales the stored sections' search indexes were folded in, of the current generation. */
  foldLocales(bookId: string, generation: string): Promise<string[]>;
  /** The sections of the current generation an in-book search cannot skip. */
  searchCandidates(
    bookId: string,
    generation: string,
    input: SearchCandidatesInput,
    signal?: AbortSignal,
  ): Promise<SearchCandidates>;
  remove(bookId: string): Promise<void>;
}

/** Most UTF-16 units in one stored part. */
export const PART_UNITS = 128 * 1024;
/** Most text units one write carries. */
const WRITE_BATCH_UNITS = 512 * 1024;
/** Most text units one read returns. */
const READ_BUDGET_UNITS = 1024 * 1024;
/** Rows per listing page. */
const PAGE_ROWS = 5000;

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

/** `text` in parts of at most `size` units, never splitting a surrogate pair. */
export function textParts(text: string, size = PART_UNITS): string[] {
  if (text.length <= size) return [text];
  const parts: string[] = [];
  let from = 0;
  while (from < text.length) {
    let to = Math.min(text.length, from + size);
    if (to < text.length && isHighSurrogate(text.charCodeAt(to - 1))) to--;
    parts.push(text.slice(from, to));
    from = to;
  }
  return parts;
}

const corrupt = () => new AppError("db/error", "Invalid stored book text");

type PartItem<Done> = { part: number; text: string; done?: Done };
/** Items in write calls of bounded size; a text's last part carries what it is. */
function* batches<T>(items: T[]): Generator<T[]> {
  let batch: T[] = [];
  let units = 0;
  for (const item of items) {
    const size = (item as { text: string }).text.length;
    if (batch.length && units + size > WRITE_BATCH_UNITS) {
      yield batch;
      batch = [];
      units = 0;
    }
    batch.push(item);
    units += size;
  }
  if (batch.length) yield batch;
}

function partItems<Done>(text: string, done: Done): PartItem<Done>[] {
  const parts = textParts(text);
  return parts.map((part, index) => ({ part: index, text: part, ...(index === parts.length - 1 ? { done } : {}) }));
}

type TextParts = { parts: string[]; nextPart: number | null };
type PieceRead = {
  sectionIndex: number;
  href: string | null;
  chars: number;
  cuts: unknown;
  layout: unknown;
} & TextParts;
type RawCuts = {
  sectionIndex: number;
  href: string | null;
  chars: number;
  hasText: boolean;
  cuts: unknown;
  outline?: unknown;
};
type RawChapter = Omit<ChapterMeta, "title"> & { title?: string | null };

/** Over the native store (book_text.rs), through `platform/ipc`. */
export function createNativeBookTextStorage(call: typeof invoke = invoke): BookTextStorage {
  /** A native scan its signal cancels, by the id it is started with. */
  const cancellable = async <T>(signal: AbortSignal | undefined, start: (searchId: string) => Promise<T>) => {
    signal?.throwIfAborted();
    const searchId = crypto.randomUUID();
    const cancel = () => {
      void call("book_text_cancel_search", { searchId }).catch(() => {
        /* The scan ends on its own; a cancellation that misses it changes nothing. */
      });
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const result = await start(searchId);
      signal?.throwIfAborted();
      return result;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  };
  const pieceRead = async (bookId: string, generation: string, sectionIndex: number, fromPart: number) =>
    call<PieceRead | null>("book_text_read_piece", {
      bookId,
      generation,
      sectionIndex,
      fromPart,
      budget: READ_BUDGET_UNITS,
    });
  const rest = async (first: TextParts, more: (part: number) => Promise<TextParts | null>) => {
    const parts = [...first.parts];
    let next = first.nextPart;
    while (next !== null) {
      const page = await more(next);
      if (!page || !page.parts.length) throw corrupt();
      parts.push(...page.parts);
      next = page.nextPart;
    }
    return parts.join("");
  };
  return {
    state: (bookId) => call<TextRun | null>("book_text_state", { bookId }),
    begin: (bookId, input) =>
      call<{ run: TextRun; done: number[] }>("book_text_begin", {
        bookId,
        contentVersion: input.contentVersion,
        sectionCount: input.sectionCount,
        required: input.required,
        reset: input.reset,
      }),
    putPieces: async (bookId, generation, pieces) => {
      // A section's search index follows its text, in the same writes.
      type Entry = { fold: boolean; sectionIndex: number } & PartItem<unknown>;
      const entries: Entry[] = pieces.flatMap((piece) => [
        ...partItems(piece.text, {
          parts: textParts(piece.text).length,
          chars: piece.text.length,
          href: piece.href ?? null,
          hasText: piece.text.trim().length > 0,
          cuts: piece.cuts,
          layout: piece.layout,
          outline: piece.outline ?? null,
        }).map((item) => ({ fold: false, sectionIndex: piece.sectionIndex, ...item })),
        ...(piece.searchIndex
          ? partItems(piece.searchIndex.text, {
              parts: textParts(piece.searchIndex.text).length,
              units: piece.searchIndex.text.length,
              locale: piece.searchIndex.locale,
              hasText: piece.searchIndex.hasText,
            }).map((item) => ({ fold: true, sectionIndex: piece.sectionIndex, ...item }))
          : []),
      ]);
      for (const batch of batches(entries)) {
        const items = batch.filter((entry) => !entry.fold).map(({ fold: _fold, ...item }) => item);
        const folds = batch.filter((entry) => entry.fold).map(({ fold: _fold, ...item }) => item);
        await call("book_text_put_pieces", { bookId, generation, items, folds });
      }
    },
    putOutcomes: (bookId, generation, failures, unsupported) =>
      call("book_text_put_outcomes", { bookId, generation, failures, unsupported }),
    pieceCuts: async (bookId, generation, outlines) => {
      const rows: PieceCutsRow[] = [];
      let from = 0;
      for (;;) {
        const page = await call<RawCuts[]>("book_text_piece_cuts", {
          bookId,
          generation,
          from,
          limit: PAGE_ROWS,
          outlines,
        });
        for (const row of page) {
          const cuts = parsePieceCuts(row.cuts, row.chars);
          const outline =
            row.outline === undefined || row.outline === null ? undefined : parseSectionOutline(row.outline);
          if (!cuts || outline === null) throw corrupt();
          rows.push({
            sectionIndex: row.sectionIndex,
            ...(row.href === null ? {} : { href: row.href }),
            chars: row.chars,
            hasText: row.hasText,
            cuts,
            ...(outline ? { outline } : {}),
          });
        }
        if (page.length < PAGE_ROWS) return rows;
        from = page[page.length - 1]!.sectionIndex + 1;
      }
    },
    readPiece: async (bookId, generation, sectionIndex) => {
      const first = await pieceRead(bookId, generation, sectionIndex, 0);
      if (!first) return null;
      const text = await rest(first, (part) => pieceRead(bookId, generation, sectionIndex, part));
      const cuts = parsePieceCuts(first.cuts, text.length);
      const layout = parsePieceLayout(first.layout, text.length);
      if (text.length !== first.chars || !cuts || !layout) throw corrupt();
      return {
        sectionIndex,
        ...(first.href === null ? {} : { href: first.href }),
        text,
        cuts,
        layout,
      };
    },
    resetChapters: (bookId, generation) => call("book_text_reset_chapters", { bookId, generation }),
    putChapters: async (bookId, generation, chapters) => {
      const items = chapters.flatMap(({ index, chapter }) =>
        partItems(chapter.text, {
          parts: textParts(chapter.text).length,
          chars: chapter.text.length,
          title: chapter.title ?? null,
          hrefs: chapter.hrefs ?? [],
          sources: chapter.sources,
          blocks: chapter.layout.paragraphs.length,
          unit: chapter.layout.unit,
          layout: chapter.layout,
        }).map((item) => ({ chapterIndex: index, ...item })),
      );
      for (const batch of batches(items)) await call("book_text_put_chapters", { bookId, generation, items: batch });
    },
    finalize: (bookId, generation, chapterCount, outline) =>
      call<TextRun>("book_text_finalize", { bookId, generation, chapterCount, outline }),
    chapters: async (bookId, generation) => {
      const run = await call<TextRun | null>("book_text_state", { bookId });
      if (!run || run.generation !== generation) throw new AppError("reader/stale-location", "Text was replaced");
      const metas: ChapterMeta[] = [];
      for (;;) {
        const page = await call<RawChapter[]>("book_text_chapters", {
          bookId,
          generation,
          from: metas.length,
          limit: PAGE_ROWS,
        });
        for (const row of page) {
          if (
            row.index !== metas.length ||
            !sourcesValid(row.sources, run.sectionCount, row.chars) ||
            (row.unit !== "paragraph" && row.unit !== "page")
          )
            throw corrupt();
          metas.push({
            index: row.index,
            ...(typeof row.title === "string" ? { title: row.title } : {}),
            chars: row.chars,
            hrefs: row.hrefs,
            sources: row.sources,
            blocks: row.blocks,
            unit: row.unit,
          });
        }
        if (page.length < PAGE_ROWS) return metas;
      }
    },
    readChapter: async (bookId, generation, index, want) => {
      const read = (fromPart: number, budget: number, withLayout: boolean) =>
        call<({ layout?: unknown } & TextParts) | null>("book_text_read_chapter", {
          bookId,
          generation,
          chapterIndex: index,
          fromPart,
          budget,
          withLayout,
        });
      const first = await read(0, want.text ? READ_BUDGET_UNITS : 0, want.layout);
      if (!first) return null;
      const text = want.text ? await rest(first, (part) => read(part, READ_BUDGET_UNITS, false)) : undefined;
      let layout: ChapterLayout | undefined;
      if (want.layout) {
        // A layout is checked against its text's length; without the text, against its own last offset.
        const length = text?.length ?? Number.MAX_SAFE_INTEGER;
        layout = parseStoredLayout(first.layout, length) ?? undefined;
        if (!layout) throw corrupt();
      }
      return { ...(text === undefined ? {} : { text }), ...(layout ? { layout } : {}) };
    },
    outline: async (bookId, generation) => {
      const raw = await call<unknown>("book_text_outline", { bookId, generation });
      if (raw === null || raw === undefined) return null;
      const outline = parseNavigation(raw);
      if (!outline) throw corrupt();
      return outline;
    },
    search: (bookId, generation, input, signal) =>
      cancellable<ChapterHit[]>(signal, (searchId) =>
        call("book_text_search", {
          bookId,
          generation,
          queries: input.queries,
          limit: input.limit,
          through: input.throughChapterIndex ?? null,
          searchId,
        }),
      ),
    searchShelf: (input, signal) =>
      cancellable<ShelfTextSearchResult>(signal, (searchId) =>
        call("book_text_search_shelf", {
          bookIds: input.bookIds,
          virtualVersions: input.virtualVersions,
          queries: input.queries,
          limit: input.limit,
          searchId,
        }),
      ),
    foldLocales: (bookId, generation) => call<string[]>("book_text_fold_locales", { bookId, generation }),
    searchCandidates: (bookId, generation, input, signal) =>
      cancellable<SearchCandidates>(signal, (searchId) =>
        call("book_text_search_candidates", {
          bookId,
          generation,
          needles: input.needles,
          scope: input.scope,
          from: input.from,
          want: input.want,
          searchId,
        }),
      ),
    remove: (bookId) => call("book_text_remove", { bookId }),
  };
}

type MemoryBook = {
  run: TextRun & { book: string; requiredList: number[]; outline: NavigationItem[] | null };
  pieces: Map<number, TextPiece>;
  chapters: Map<number, ExtractedChapter>;
};

/**
 * The same contract in memory, for tests and hosts without the native store.
 * Search uses the shared definition the native search mirrors.
 */
export function createMemoryBookTextStorage(): BookTextStorage & { books: Map<string, MemoryBook> } {
  const books = new Map<string, MemoryBook>();
  let generations = 0;
  const stale = () => new AppError("reader/stale-location", "Text was replaced");
  const runOf = (book: MemoryBook): TextRun => {
    const { book: _id, requiredList: _list, outline: _outline, ...run } = book.run;
    return structuredClone({ ...run, completed: book.pieces.size });
  };
  const open = (bookId: string, generation: string) => {
    const book = books.get(bookId);
    if (!book || book.run.generation !== generation || book.run.finalized) throw stale();
    return book;
  };
  const published = (bookId: string, generation: string) => {
    const book = books.get(bookId);
    if (!book || book.run.generation !== generation || !book.run.finalized) throw stale();
    return book;
  };
  const current = (bookId: string, generation: string) => {
    const book = books.get(bookId);
    if (!book || book.run.generation !== generation) throw stale();
    return book;
  };
  return {
    books,
    state: async (bookId) => {
      const book = books.get(bookId);
      return book ? runOf(book) : null;
    },
    begin: async (bookId, input) => {
      if (new Set(input.required).size !== input.required.length || input.required.some((i) => i >= input.sectionCount))
        throw new AppError("library/invalid-input", "Required sections must be unique section indexes");
      const prior = books.get(bookId);
      const resumes =
        !input.reset &&
        prior?.run.contentVersion === input.contentVersion &&
        prior.run.sectionCount === input.sectionCount &&
        JSON.stringify(prior.run.requiredList) === JSON.stringify(input.required);
      if (resumes) {
        if (!prior.run.finalized) {
          prior.run.failures = [];
          prior.run.unsupported = [];
        }
        return { run: runOf(prior), done: [...prior.pieces.keys()].sort((a, b) => a - b) };
      }
      const book: MemoryBook = {
        run: {
          book: bookId,
          contentVersion: input.contentVersion,
          generation: `generation-${++generations}`,
          sectionCount: input.sectionCount,
          required: input.required.length,
          requiredList: [...input.required],
          completed: 0,
          failures: [],
          unsupported: [],
          hasText: false,
          finalized: false,
          extractedAt: new Date().toISOString(),
          chapterCount: 0,
          outline: null,
        },
        pieces: new Map(),
        chapters: new Map(),
      };
      books.set(bookId, book);
      return { run: runOf(book), done: [] };
    },
    putPieces: async (bookId, generation, pieces) => {
      const book = open(bookId, generation);
      for (const piece of pieces) {
        if (!book.run.requiredList.includes(piece.sectionIndex))
          throw new AppError("library/invalid-input", "A section outside the run's required sections");
        book.pieces.set(piece.sectionIndex, structuredClone(piece));
        book.run.failures = book.run.failures.filter((failure) => failure.sectionIndex !== piece.sectionIndex);
        book.run.hasText ||= piece.text.trim().length > 0;
      }
    },
    putOutcomes: async (bookId, generation, failures, unsupported) => {
      const book = open(bookId, generation);
      book.run.failures = structuredClone(failures).sort((a, b) => a.sectionIndex - b.sectionIndex);
      book.run.unsupported = [...unsupported].sort((a, b) => a - b);
    },
    pieceCuts: async (bookId, generation, outlines) => {
      const book = current(bookId, generation);
      return [...book.pieces.values()]
        .sort((a, b) => a.sectionIndex - b.sectionIndex)
        .map((piece) => ({
          sectionIndex: piece.sectionIndex,
          ...(piece.href === undefined ? {} : { href: piece.href }),
          chars: piece.text.length,
          hasText: piece.text.trim().length > 0,
          cuts: structuredClone(piece.cuts),
          ...(outlines && piece.outline ? { outline: structuredClone(piece.outline) } : {}),
        }));
    },
    readPiece: async (bookId, generation, sectionIndex) => {
      const piece = current(bookId, generation).pieces.get(sectionIndex);
      if (!piece) return null;
      const { outline: _outline, searchIndex: _searchIndex, ...rest } = structuredClone(piece);
      return rest;
    },
    resetChapters: async (bookId, generation) => {
      open(bookId, generation).chapters.clear();
    },
    putChapters: async (bookId, generation, chapters) => {
      const book = open(bookId, generation);
      for (const { index, chapter } of chapters) book.chapters.set(index, structuredClone(chapter));
    },
    finalize: async (bookId, generation, chapterCount, outline) => {
      const book = open(bookId, generation);
      if (!book.run.required || book.pieces.size !== book.run.required)
        throw new AppError("library/invalid-input", "Every required section must be read before publishing");
      if (book.chapters.size !== chapterCount || [...book.chapters.keys()].some((index) => index >= chapterCount))
        throw new AppError("library/invalid-input", "The published chapters are incomplete");
      book.run.finalized = true;
      book.run.chapterCount = chapterCount;
      book.run.outline = outline ? structuredClone(outline) : null;
      book.run.extractedAt = new Date().toISOString();
      return runOf(book);
    },
    chapters: async (bookId, generation) => {
      const book = published(bookId, generation);
      return [...book.chapters.entries()]
        .sort(([a], [b]) => a - b)
        .map(([index, chapter]) => ({
          index,
          ...(chapter.title === undefined ? {} : { title: chapter.title }),
          chars: chapter.text.length,
          hrefs: [...(chapter.hrefs ?? [])],
          sources: structuredClone(chapter.sources),
          blocks: chapter.layout.paragraphs.length,
          unit: chapter.layout.unit,
        }));
    },
    readChapter: async (bookId, generation, index, want) => {
      const chapter = published(bookId, generation).chapters.get(index);
      if (!chapter) return null;
      return {
        ...(want.text ? { text: chapter.text } : {}),
        ...(want.layout ? { layout: structuredClone(chapter.layout) } : {}),
      };
    },
    outline: async (bookId, generation) => structuredClone(published(bookId, generation).run.outline),
    search: async (bookId, generation, input, signal) => {
      signal?.throwIfAborted();
      const book = published(bookId, generation);
      const chapters = [...book.chapters.entries()]
        .sort(([a], [b]) => a - b)
        .filter(([index]) => input.throughChapterIndex === undefined || index <= input.throughChapterIndex)
        .map(([, chapter]) => chapter);
      return searchChapters(chapters, input.queries, input.limit);
    },
    // Of the books it was given text for, each as current; which books the shelf
    // holds and how their hits share the answer is the native store's to know.
    searchShelf: async (input, signal) => {
      signal?.throwIfAborted();
      const named = input.bookIds ?? [...books.keys()];
      const read = named.filter((bookId) => books.get(bookId)?.run.finalized);
      const hits = read.flatMap((bookId) => {
        const chapters = [...books.get(bookId)!.chapters.entries()].sort(([a], [b]) => a - b).map(([, value]) => value);
        return searchChapters(chapters, input.queries, input.limit).map((hit) => ({ ...hit, bookId }));
      });
      return {
        hits: hits.slice(0, input.limit),
        searched: read.length,
        withoutText: named.length - read.length,
        notReached: 0,
        truncated: hits.length > input.limit,
      };
    },
    foldLocales: async (bookId, generation) => {
      const book = current(bookId, generation);
      const locales = new Set<string>();
      for (const piece of book.pieces.values()) if (piece.searchIndex) locales.add(piece.searchIndex.locale);
      return [...locales].sort();
    },
    searchCandidates: async (bookId, generation, input, signal) => {
      signal?.throwIfAborted();
      const book = current(bookId, generation);
      const needles = new Map(input.needles.map((needle) => [needle.locale, needle.text]));
      if (input.want < 1 || needles.size !== input.needles.length || [...needles.values()].some((text) => !text))
        throw new AppError("library/invalid-input", "A prefilter needs one non-empty needle per locale");
      const inScope = (index: number) =>
        !input.scope || input.scope.some(([start, end]) => start <= index && index < end);
      const result: SearchCandidates = { sections: [], through: book.run.sectionCount, textSeen: false };
      for (let index = input.from; index < book.run.sectionCount; index++) {
        if (!inScope(index)) continue;
        const fold = book.pieces.get(index)?.searchIndex;
        const needle = fold && needles.get(fold.locale);
        if (fold && needle !== undefined && !fold.text.includes(needle)) {
          result.textSeen ||= fold.hasText;
          continue;
        }
        result.sections.push(index);
        if (result.sections.length === input.want) {
          result.through = index + 1;
          break;
        }
      }
      return result;
    },
    remove: async (bookId) => {
      books.delete(bookId);
    },
  };
}

export type { PieceCuts, PieceLayout, SectionOutline };
