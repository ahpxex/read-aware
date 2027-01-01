/**
 * 正文工具（doc §6 / §11.5 的读端）：目录、按章节读正文、全文检索。
 * 章节按阅读坐标读取：章 → 块（段落，分页书为一页）→ 句，与 reading_cursor
 * 给出的位置、检索命中回报的段落是同一套地址。一次最多 12k 字符（绝大多数
 * 章节一次读完），在句子边界上截断并给出续读地址；检索一次收多个查询变体
 * —— 都是为了压掉模型的额外往返：换词重试和逐片翻页每次都是一个完整的
 * LLM round trip。
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  addressAt,
  AppError,
  blocksIn,
  clipText,
  offsetOf,
  readWindow,
  foldForSearch,
  spanAt,
  type BookTextSnapshot,
  type BookTocEntry,
  type ChapterLayout,
  type Id,
} from "@read-aware/core";
import { chapterLayout, type ChapterRange } from "../runtime/reading-position";
import type { RuntimeDeps } from "../ports";
import type { ThreadScope } from "../thread-scope";
import { normalizeBookIdParam, requireShelfBooks, resolveBookId as resolveScopedBookId } from "./current-book";
import { pageOf } from "./paging";
import { textResult } from "./tool-result";
import type { AgentTurnState } from "./turn-state";
import { BEYOND_READER_POSITION, readingFence } from "./spoiler-access";
import { arr, num, obj, int, oneOf, opt, str } from "@earendil-works/pi-schema";

/**
 * How long a tool waits for a book's text that is still being read into the
 * index. Most books take a second or two; a long PDF goes on after it.
 */
const TEXT_WAIT_MS = 20_000;
const TEXT_STILL_BEING_READ =
  "The app is still reading this book's text, and goes on by itself. Nothing was looked up, so this says nothing about what the book contains. Tell the reader how far it is (textState.progress) and that they can ask again in a while; do not retry in this reply.";

/** Why a book has nothing to read or search, when it has not: a scan or a comic, or a kind no text is taken from. */
function nothingToRead({ status, text }: BookTextSnapshot): string | undefined {
  if (status === "ready" && text === "textless")
    return "This book has no text in it, only pictures of its pages (a scan or a comic), so nothing can be read or searched. Do not retry, and do not conclude anything about what it says. To see a page, try list_book_images and read_book_image.";
  if (status === "unsupported")
    return "No text can be taken from this book's file, so nothing was read or searched. Do not retry, and do not conclude anything about what it says.";
  return undefined;
}

/** The most text one read_chapter call returns. */
const READ_BUDGET_CHARS = 12000;
/** Blocks read on each side of the reader's position or selection, unless the call says otherwise. */
const AROUND_CONTEXT_BLOCKS = 2;
const MAX_AROUND_CONTEXT_BLOCKS = 20;
const MAX_OUTLINE_HEADINGS = 40;
/** Hits one search_book_text call returns. */
const MAX_SEARCH_HITS = 16;
/** Books one shelf search may name. */
const MAX_SEARCH_BOOKS = 500;
/**
 * A table of contents up to this size (serialized) is returned whole, as it
 * always was; a longer one (a collected works can list tens of thousands of
 * entries) comes in pages of about this size, or filtered by title.
 */
const TOC_WHOLE_CHARS = 40000;
const TOC_PAGE_CHARS = 24000;

/** Titles compared as a reader types them: width, case and runs of spaces do not matter. */
const foldTitle = (value: string) => foldForSearch(value).replace(/\s+/g, " ").trim();

/** A run a query's space cannot split: digits, or letters of a cased script. */
const RUN = [/\p{N}/u, /\p{Ll}/u];
const continuesRun = (before: string | undefined, first: string) =>
  before !== undefined && RUN.some((run) => run.test(before) && run.test(first));

/**
 * Whether a title path holds every space-separated term of a folded query,
 * in the query's order. A reader names a nested entry by its parts ("第98卷
 * 第300篇", "book 2 chapter 3") while a path joins them with a separator,
 * so the parts are found one after another rather than as one string. The
 * first part may be any fragment, as a lone query always could; a later part
 * follows a space, so it starts a word: "letter 7-999" is not "letter 17-999".
 */
function titleHasTerms(path: string, terms: readonly string[]): boolean {
  const folded = foldTitle(path);
  let at = 0;
  for (const [position, term] of terms.entries()) {
    let found = folded.indexOf(term, at);
    while (found >= 0 && position > 0 && continuesRun(folded[found - 1], term[0]!))
      found = folded.indexOf(term, found + 1);
    if (found < 0) return false;
    at = found + term.length;
  }
  return true;
}

type FlatTocEntry = Omit<BookTocEntry, "children"> & { depth: number };
/**
 * A nested navigation TOC in reading order, each entry with its depth instead
 * of its children, and beside it the labels from the top down to it.
 */
function flattenToc(
  entries: readonly BookTocEntry[],
  depth = 0,
  out: { entry: FlatTocEntry; path: string }[] = [],
  above = "",
): { entry: FlatTocEntry; path: string }[] {
  for (const { children, ...entry } of entries) {
    const path = above ? `${above} › ${entry.label}` : entry.label;
    out.push({ entry: { ...entry, depth }, path });
    flattenToc(children, depth + 1, out, path);
  }
  return out;
}

/**
 * Blocks as the model reads them: one per line, each led by its address. A
 * block the read enters part-way says which sentence it starts from, and a
 * heading keeps its level.
 */
function renderBlocks(text: string, layout: ChapterLayout, start: number, end: number): string {
  return blocksIn(layout, start, end)
    .map((block) => {
      const label =
        block.start > layout.paragraphs[block.paragraph]!
          ? `[${block.paragraph}, from sentence ${addressAt(layout, block.start).sentence}]`
          : `[${block.paragraph}]`;
      const heading = block.level ? `${"#".repeat(block.level)} ` : "";
      return `${label} ${heading}${text.slice(block.start, block.end).trim()}`;
    })
    .join("\n");
}

/**
 * Where a focus sits in its chapter, spelled out: its block among the
 * chapter's blocks (zero-based, like every address) and how far into the
 * chapter that is.
 */
function placeInChapter(layout: ChapterLayout, focus: ChapterRange, length: number): string {
  const block = addressAt(layout, focus.start).paragraph;
  const through = length > 0 ? Math.round((Math.min(length, focus.start) / length) * 100) : 0;
  return `${layout.unit} ${block} of ${layout.paragraphs.length} (zero-based), about ${through}% of the way through the chapter`;
}

/** The chapter's own headings up to `end`: how the chapter is divided, for placing a passage in it. */
function chapterOutline(text: string, layout: ChapterLayout, end: number) {
  const headings = (layout.headings ?? []).filter((heading) => layout.paragraphs[heading.paragraph]! < end);
  // A lone heading that opens the chapter is its title, which the result already carries.
  if (headings.length < 2 && (headings[0]?.paragraph ?? 0) === 0) return [];
  return headings.slice(0, MAX_OUTLINE_HEADINGS).map((heading) => ({
    paragraph: heading.paragraph,
    level: heading.level,
    title: clipText(
      text.slice(layout.paragraphs[heading.paragraph]!, layout.paragraphs[heading.paragraph + 1] ?? text.length).trim(),
      120,
    ),
  }));
}

/** 数字参数归一化（模型偶发发成字符串数字）；非数字返回 undefined。 */
function asIndex(value: unknown): number | undefined {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

export function buildBookTextTools(scope: ThreadScope, deps: RuntimeDeps, turnState?: AgentTurnState): AgentTool[] {
  const defaultBookId = scope.kind === "book" ? scope.bookId : undefined;

  const resolveBookId = (raw?: string): Id => resolveScopedBookId(scope, raw);

  const getToc: AgentTool = {
    name: "get_toc",
    label: "Table of contents",
    description:
      "Read table of contents. view=navigation returns the original hierarchical TOC with versioned locations for open_book; ordinal is TOC order, never a read_chapter coordinate. Null locations are non-navigable headings. Default view=chapters returns the indexed table of contents. Each entry carries chapterIndex (an internal tool coordinate, NOT a printed chapter number) and the original title. Match the reader's chapter number/name against the title, including any part/volume; copy its chapterIndex without arithmetic. Front matter and unnumbered sections also have indices. In replies cite the title; never invent a chapter number from the index. chars = text length; blocks = how many paragraphs read_chapter can address in the chapter (pages when unit is page); one read returns up to 12000 chars. A TOC does not prove whether a topic appears in the prose: if the reader asks you to check coverage, continue with search_book_text or read_chapter in this same turn instead of offering to look later. Empty results carry textState. Only ready plus textless proves every required section was read successfully with no extractable text; available text can have no indexed chapters. Preparing, unsupported and unavailable are not textless. A long table of contents (a collected works can have tens of thousands of entries) comes in pages: the result then carries total and next; pass from=next for the following page, or titleQuery to find entries by title instead of paging. bookId defaults to the current book.",
    parameters: obj({
      bookId: opt(str()),
      view: opt(
        oneOf(["chapters", "navigation"], {
          description:
            "chapters (default): indexed chapter titles/coordinates for read_chapter. navigation: original nested TOC with versioned locations for open_book; source section indices are NOT chapterIndex.",
        }),
      ),
      titleQuery: opt(
        str({
          description:
            'Only entries whose title contains this text (ignoring case, width and spacing), e.g. a chapter number or name the reader mentioned. Space-separated parts are matched in order across the entry\'s place in the contents, so "第3卷 第12篇" or "part 2 chapter 4" finds a nested entry. Prefer it to paging through a long table of contents.',
        }),
      ),
      from: opt(
        int({
          minimum: 0,
          description:
            "Where a page starts: the `next` a previous long result reported (a position in the list, not a chapterIndex). Default 0.",
        }),
      ),
    }),
    execute: async (_id, params, signal) => {
      const {
        bookId,
        view = "chapters",
        titleQuery,
        from = 0,
      } = params as { bookId?: string; view?: "chapters" | "navigation"; titleQuery?: string; from?: number };
      const target = resolveBookId(bookId);
      await requireShelfBooks(scope, deps, target);
      const needle = titleQuery === undefined ? "" : foldTitle(titleQuery);
      const terms = needle.split(" ");
      const matches = (title: string | undefined) => !needle || (title !== undefined && titleHasTerms(title, terms));
      /**
       * The list whole when it is short and unfiltered (as it always was), else
       * the page from `from`, with where to go on.
       */
      const paged = <T>(
        key: string,
        all: readonly T[],
        whole: () => unknown,
        note: string,
        about: Record<string, unknown> = {},
      ) => {
        if (!needle && from === 0 && JSON.stringify(all).length <= TOC_WHOLE_CHARS) return textResult(whole());
        const { page, nextOffset: next } = pageOf(all, { offset: Math.min(from, all.length), chars: TOC_PAGE_CHARS });
        return textResult({
          ...about,
          [key]: page,
          total: all.length,
          from,
          next,
          ...(needle ? { titleQuery } : {}),
          note: next === null ? note : `${note} More entries follow: call get_toc again with from=${next}.`,
        });
      };
      signal?.throwIfAborted();
      if (view === "navigation") {
        const navigation = await deps.bookText.getNavigationToc(target, signal);
        signal?.throwIfAborted();
        const coordinatePolicy =
          "Versioned navigation locations, not indexed chapter coordinates. Use returned locations with open_book; use view=chapters for read_chapter indices. Cite original titles, never infer printed numbering from an index.";
        const flat = flattenToc(navigation.entries)
          .filter(({ path }) => matches(path))
          .map(({ entry }) => entry);
        return paged(
          "entries",
          flat,
          () => ({ ...navigation, coordinatePolicy }),
          `${coordinatePolicy} A long navigation TOC is listed flat in reading order, depth giving each entry's nesting.`,
          // The tools that take a section of this book ask for its version, however long its contents are.
          { bookId: navigation.bookId, contentVersion: navigation.contentVersion },
        );
      }
      if (view !== "chapters") throw new AppError("reader/invalid-target", "Unknown table of contents view");
      const textState = await deps.bookText.prepare(target, { waitMs: TEXT_WAIT_MS, signal });
      signal?.throwIfAborted();
      const toc = await deps.bookText.getToc(target);
      if (toc.length === 0) {
        if (textState.status === "error" || textState.status === "partial")
          throw new AppError(
            textState.errorCode ?? "library/text-extraction-failed",
            "The book's text could not be read, or only in part",
          );
        return textResult({
          chapters: [],
          textState,
          note:
            textState.status === "preparing"
              ? TEXT_STILL_BEING_READ
              : textState.text === "textless"
                ? "All required sections were read successfully and contain no extractable text. Do not retry the same extraction."
                : textState.text === "available"
                  ? "Text exists, but no chapters meet the current chapter indexing policy. Exact location search uses a separate source."
                  : "Derived text is not available. This is not evidence that the book has no text layer.",
        });
      }
      // hrefs 是运行时的反查键（阅读位置 → 章节），对模型是纯噪音。
      // Printed chapter numbering belongs to the publisher title, never array order.
      const entries = toc
        .filter((chapter) => matches(chapter.title))
        .map(({ index, title, chars, blocks, unit }) => ({
          chapterIndex: index,
          title,
          chars,
          ...(blocks === undefined ? {} : { blocks }),
          ...(unit === "page" ? { unit } : {}),
        }));
      return paged(
        "chapters",
        entries,
        () => entries,
        "Each chapterIndex is a read_chapter coordinate; cite the title, never a number derived from the index.",
      );
    },
  };

  const readChapter: AgentTool = {
    name: "read_chapter",
    label: "Read chapter",
    description:
      'Read a chapter\'s actual text by reading coordinates: chapter → block (a paragraph; a page when unit is "page") → sentence, all zero-based. They are the coordinates reading_cursor reports and search_book_text hits carry. Each returned block is one line led by its index, e.g. "[12] …"; headings keep their level ("[0] ## …"). One call returns up to 12000 chars in whole sentences and reports next (where to continue) or null when the range is complete. Three ways to call it: (1) around="position" or around="selection" reads the reader\'s current page or the passage they selected this turn with `context` blocks on each side, and reports where it sits (placeInChapter and focus), blocks.total and the chapter\'s outline — use this first for "what does this sentence/paragraph mean" or "what is its role in this chapter", then widen with (2); (2) chapterIndex + paragraph (+ sentence) reads from that address; (3) chapterIndex alone reads from the start. In a narrative book the reader has not finished, the reader\'s own chapter is returned only up to their position (readerPosition marks it; nothing after it is returned) and later chapters are refused unless the reader approved request_spoiler_access in this reply. After reading, complete the reader\'s requested answer in this turn. Need several chapters or ranges? Issue the calls together in one batch — they run in parallel. bookId defaults to the current book.',
    parameters: obj({
      chapterIndex: opt(
        num({
          description:
            "Internal chapterIndex copied from get_toc, search_book_text or reading_cursor. Match printed chapter numbers against the title, not array order. Cite the returned chapterTitle in replies; an index is never a printed chapter number. Omit with around.",
        }),
      ),
      paragraph: opt(int({ minimum: 0, description: "Block to start from (default 0). Omit with around." })),
      sentence: opt(
        int({
          minimum: 0,
          description: "Sentence inside that block to start from (default 0); use a returned next.",
        }),
      ),
      around: opt(
        oneOf(["position", "selection"], {
          description:
            "Read around the reader's current position, or around the passage they selected in this message. The chapter and address come from this turn's reading_cursor.",
        }),
      ),
      context: opt(
        int({
          minimum: 0,
          maximum: MAX_AROUND_CONTEXT_BLOCKS,
          description: `With around: blocks to include before and after it (default ${AROUND_CONTEXT_BLOCKS}, at most ${MAX_AROUND_CONTEXT_BLOCKS}).`,
        }),
      ),
      bookId: opt(str()),
    }),
    execute: async (_id, params, signal) => {
      const raw = params as {
        chapterIndex?: unknown;
        paragraph?: unknown;
        sentence?: unknown;
        around?: unknown;
        context?: unknown;
        bookId?: string;
      };
      const target = resolveBookId(raw.bookId);
      let chapterIndex = asIndex(raw.chapterIndex);
      let focus: ChapterRange | undefined;
      if (raw.around !== undefined) {
        if (raw.around !== "position" && raw.around !== "selection")
          throw new Error('around must be "position" or "selection"');
        if (target !== defaultBookId)
          throw new Error("around reads the book this conversation is about; pass chapterIndex and paragraph instead");
        focus = turnState?.readingRanges?.[raw.around];
        if (!focus)
          throw new Error(
            raw.around === "selection"
              ? "No selected passage was located for this message (nothing selected, or the book's text is not prepared). Read by chapterIndex and paragraph instead."
              : "No reading position was located for this message (the reader is not in this book, or its text is not prepared). Read by chapterIndex and paragraph instead.",
          );
        if (chapterIndex !== undefined && chapterIndex !== focus.chapterIndex)
          throw new Error(
            `around="${raw.around}" is in chapterIndex ${focus.chapterIndex}; omit chapterIndex, or read chapterIndex ${chapterIndex} by paragraph`,
          );
        chapterIndex = focus.chapterIndex;
      }
      if (chapterIndex === undefined) {
        throw new Error("chapterIndex must be a non-negative integer");
      }
      await requireShelfBooks(scope, deps, target);
      const fence = readingFence(scope, turnState, target);
      // The reader's own chapter is read up to where they are; chapters after it not at all.
      // A passage the reader selected is theirs wherever it lies: past the boundary it is
      // returned as its own text, with nothing around it. The boundary follows the page the
      // reader is on, never the selection.
      let readerThrough: number | undefined;
      const reachedHere = chapterIndex === fence?.readerChapterIndex && fence.readerChapterThrough !== undefined;
      if (fence && chapterIndex > fence.throughChapterIndex) {
        if (reachedHere) readerThrough = fence.readerChapterThrough;
        else if (raw.around === "selection") readerThrough = 0;
        else
          throw new Error(
            `chapterIndex ${chapterIndex} (reader chapter index ${fence.readerChapterIndex ?? fence.throughChapterIndex}) is ${BEYOND_READER_POSITION}`,
          );
      }
      const textState = await deps.bookText.prepare(target, { waitMs: TEXT_WAIT_MS, signal });
      signal?.throwIfAborted();
      if (textState.status === "preparing") return textResult({ textState, note: TEXT_STILL_BEING_READ });
      const [text, toc] = await Promise.all([
        deps.bookText.getChapterText(target, chapterIndex),
        deps.bookText.getToc(target),
      ]);
      const chapterTitle = toc.find((chapter) => chapter.index === chapterIndex)?.title;
      if (text === undefined || (!text && textState.text === "textless")) {
        throw new Error(
          nothingToRead(textState) ??
            `chapterIndex ${chapterIndex} is not in this book. Copy one from get_toc, which lists ${toc.length}.`,
        );
      }
      const layout = await chapterLayout(deps.bookText, target, chapterIndex, text);
      const readable = Math.min(text.length, readerThrough ?? text.length);
      let from: number;
      let to = readable;
      // The selection's own text past the boundary: [start, end), or null when all of it is within reach.
      const beyond =
        focus && raw.around === "selection" && readerThrough !== undefined && focus.end > readable
          ? { start: Math.max(readable, focus.start), end: Math.min(text.length, focus.end) }
          : null;
      if (focus) {
        const span = spanAt(layout, focus.start, focus.end);
        const context = Math.min(MAX_AROUND_CONTEXT_BLOCKS, asIndex(raw.context) ?? AROUND_CONTEXT_BLOCKS);
        from = offsetOf(layout, text.length, { paragraph: Math.max(0, span.start.paragraph - context), sentence: 0 });
        to = Math.min(to, offsetOf(layout, text.length, { paragraph: span.end.paragraph + context + 1, sentence: 0 }));
      } else {
        from = offsetOf(layout, text.length, {
          paragraph: asIndex(raw.paragraph) ?? 0,
          sentence: asIndex(raw.sentence) ?? 0,
        });
      }
      if (text.length > 0 && from >= to && !beyond) {
        throw new Error(
          from >= text.length
            ? `That address is past the end of chapterIndex ${chapterIndex}, which has ${layout.paragraphs.length} ${layout.unit}s (0 to ${layout.paragraphs.length - 1}).`
            : `That part of chapterIndex ${chapterIndex} is ${BEYOND_READER_POSITION}`,
        );
      }
      let window: { start: number; end: number; next: number | null };
      if (beyond && beyond.start > readable) {
        // Not contiguous with what the reader has reached: the selected text alone, as selected.
        window = { start: beyond.start, end: Math.min(beyond.end, beyond.start + READ_BUDGET_CHARS), next: null };
      } else if (beyond) {
        // It starts within reach and runs past the boundary: the context before it, then the selection to its own end.
        const reach = readWindow(layout, text.length, { from, to: beyond.end, budget: READ_BUDGET_CHARS });
        window = { start: reach.start, end: Math.min(reach.end, beyond.end), next: null };
      } else {
        window = readWindow(layout, text.length, { from, to, budget: READ_BUDGET_CHARS });
      }
      const first = addressAt(layout, window.start).paragraph;
      const last = addressAt(layout, Math.max(window.start, window.end - 1)).paragraph;
      const outline = chapterOutline(text, layout, readable);
      return textResult({
        bookId: target,
        chapterIndex,
        chapterTitle,
        citationLabel: chapterTitle ?? null,
        unit: layout.unit,
        blocks: { first, last, total: layout.paragraphs.length },
        ...(focus
          ? {
              focus: spanAt(layout, focus.start, focus.end),
              placeInChapter: placeInChapter(layout, focus, text.length),
            }
          : {}),
        ...(outline.length ? { outline } : {}),
        ...(reachedHere && readerThrough !== undefined
          ? {
              readerPosition: {
                ...addressAt(layout, Math.max(0, readable - 1)),
                note: beyond
                  ? "The reader's page ends here. The selected passage lies past it and is returned as its own text only."
                  : "The reader has read this chapter up to here. Nothing after it is returned.",
              },
            }
          : {}),
        ...(beyond && !reachedHere
          ? {
              note: "The selected passage lies past the reader's position in this narrative book: only its own text is returned, with nothing around or after it.",
            }
          : {}),
        coverage: { start: window.start, end: window.end, totalChars: text.length },
        text: renderBlocks(text, layout, window.start, window.end),
        next: window.next === null ? null : addressAt(layout, window.next),
      });
    },
  };

  const searchBookText: AgentTool = {
    name: "search_book_text",
    label: "Search book text",
    description:
      "Full-text search inside the books' actual prose. For who/what/relation/arc questions, query_book_graph first — it answers those directly and names the provenance chapters, turning this from a blind sweep into a targeted fetch; use THIS tool for exact wording, quotes, and anything the graph does not carry. Pass SEVERAL phrasings/synonyms in `queries` in this ONE call (results are merged and deduped) instead of retrying one query at a time — recall depends on wording and each retry costs a whole round trip. Letter case does not matter. Exact matches come first; token-level fallback matches are marked \"partial\". Each hit reports the `paragraph` it falls in, so read_chapter(chapterIndex, paragraph) jumps straight to it. throughChapterIndex is an inclusive chapter ceiling, but it cannot hide unread text later inside that same chapter. When a narrative book has cursor.visible_text and the reader has not approved request_spoiler_access in this reply, NEVER search the current or later chapters, even to gather or verify clues the reader has already seen; read the current chapter with read_chapter (it stops at the reader's position) and search only earlier chapters. bookId defaults to the current book." +
      (scope.kind === "global"
        ? " Without bookId it searches every book whose text is already on this device, most recently opened first, and a few hits from each book come before more from any; bookIds narrows that to the books named (list_books finds them by title, author, tag or collection). coverage tells what was read: a book counted in withoutText was NOT searched, so no hit there says nothing about it. Pass its bookId alone to have its text extracted and searched."
        : ""),
    parameters: obj({
      queries: arr(str({ minLength: 1, maxLength: 1024 }), {
        minItems: 1,
        description:
          "Query variants, searched together. 2-5 focused variants beat a broad sweep; anything past 12 is ignored.",
      }),
      bookId: opt(str()),
      ...(scope.kind === "global"
        ? {
            bookIds: opt(
              arr(str({ minLength: 1, maxLength: 256 }), {
                minItems: 1,
                maxItems: MAX_SEARCH_BOOKS,
                description: "Search only these books' stored texts; not together with bookId",
              }),
            ),
          }
        : {}),
      throughChapterIndex: opt(
        int({
          minimum: 0,
          description:
            "Inclusive last chapter to search. For an unfinished narrative chapter, use the previous chapter as the ceiling and read the current chapter with read_chapter.",
        }),
      ),
    }),
    execute: async (_id, params, signal) => {
      const {
        queries: rawQueries,
        bookId,
        bookIds,
        ...rest
      } = params as {
        queries: string[];
        bookId?: string;
        bookIds?: string[];
        throughChapterIndex?: unknown;
      };
      let throughChapterIndex = asIndex(rest.throughChapterIndex);
      // 变体轰炸（25 个查询）就地截断，别让 schema 报错烧掉一轮往返
      const queries = rawQueries.slice(0, 12);
      const target = normalizeBookIdParam(bookId) ?? defaultBookId;
      if (bookIds !== undefined && target) throw new Error("Pass either bookId or bookIds");
      if (throughChapterIndex !== undefined && !target) {
        throw new Error("throughChapterIndex requires bookId in the global thread");
      }
      // 围栏：未获剧透授权的检索静默收边到读者位置——结果按构造即安全，不烧往返
      const fence = readingFence(scope, turnState, target);
      if (fence) {
        throughChapterIndex = Math.min(throughChapterIndex ?? fence.throughChapterIndex, fence.throughChapterIndex);
      }
      await requireShelfBooks(scope, deps, ...(target ? [target] : (bookIds ?? [])));
      if (target) {
        const textState = await deps.bookText.prepare(target, { waitMs: TEXT_WAIT_MS, signal });
        signal?.throwIfAborted();
        if (textState.status === "preparing") return textResult({ textState, note: TEXT_STILL_BEING_READ });
        // No hits in a book that has no text would read as "the book does not say so".
        const note = nothingToRead(textState);
        if (note) return textResult({ hits: [], textState, note });
      }
      // One hit more than shown tells whether there are more.
      const found = target
        ? await deps.bookText.searchText(
            { queries, bookId: target, throughChapterIndex, limit: MAX_SEARCH_HITS + 1 },
            signal,
          )
        : undefined;
      const shelf = target
        ? undefined
        : await deps.bookText.searchShelf({ queries, bookIds, limit: MAX_SEARCH_HITS }, signal);
      const hits = found?.slice(0, MAX_SEARCH_HITS) ?? shelf!.hits;
      const truncated = found ? found.length > MAX_SEARCH_HITS : shelf!.truncated || shelf!.notReached > 0;
      // A shelf hit names its book: the reader is told titles, never ids.
      const titles = new Map(
        shelf
          ? (await deps.library.getBooks([...new Set(hits.map((hit) => hit.bookId))])).map((book) => [
              book.id,
              book.title,
            ])
          : [],
      );
      // Each hit's block, so the model can read on from it. A host without layouts reports none.
      const layouts = new Map<string, Promise<ChapterLayout | undefined>>();
      const layoutOf = (bookId: Id, chapterIndex: number) => {
        const key = `${bookId}\n${chapterIndex}`;
        let layout = layouts.get(key);
        if (!layout) {
          layout = Promise.resolve(deps.bookText.getChapterLayout?.(bookId, chapterIndex)).catch((error) => {
            deps.log?.warn("chapter layout unavailable for a search hit", error);
            return undefined;
          });
          layouts.set(key, layout);
        }
        return layout;
      };
      return textResult({
        ...(truncated
          ? { truncated: true, note: "More matches exist than are shown. Use more specific wording or fewer books." }
          : {}),
        ...(shelf
          ? {
              coverage: {
                searchedBooks: shelf.searched,
                withoutText: shelf.withoutText,
                ...(shelf.notReached ? { notReached: shelf.notReached } : {}),
              },
            }
          : {}),
        ...(throughChapterIndex !== undefined ? { throughChapterIndex } : {}),
        hits: await Promise.all(
          hits.map(async (hit) => {
            const layout = await layoutOf(hit.bookId, hit.chapterIndex);
            return {
              bookId: hit.bookId,
              ...(titles.has(hit.bookId) ? { bookTitle: titles.get(hit.bookId) } : {}),
              chapterIndex: hit.chapterIndex,
              chapterTitle: hit.chapterTitle,
              citationLabel: hit.chapterTitle ?? null,
              ...(layout ? { paragraph: addressAt(layout, hit.offset).paragraph } : {}),
              match: hit.match,
              snippet: hit.snippet,
            };
          }),
        ),
      });
    },
  };

  return [getToc, readChapter, searchBookText];
}
