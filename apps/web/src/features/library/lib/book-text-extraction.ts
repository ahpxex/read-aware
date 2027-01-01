import { AppError, buildChapterLayout, errorCode, type BookTextSnapshot } from "@read-aware/core";
import { pageHeadingOf, pageHeadingsFrom } from "./page-headings";
import type { ChapterMap, FoliateBook } from "@/features/reader/lib/foliate-engine";
import { readerChapterBlock, readSectionBlocks } from "@/features/reader/lib/reader-document-layout";
import { collapseText, pageTextBlocks } from "./book-text-layout";
import { navigationFromOutlines, navigationState, readSectionOutline } from "@/features/reader/runtime";
import { buildChapterMap } from "@foliate/chapter-map";
import { sectionDocument } from "@foliate/unreadable-section";
import { documentSearchIndex, plainSearchIndex } from "@foliate/content-navigation";
import type { ResolvedNavigation, TOCItem } from "@foliate/book";
import {
  sectionsComplete,
  snapshotFromRun,
  textComplete,
  type ExtractedChapter,
  type NavigationItem,
  type PieceCuts,
  type PieceCutsRow,
  type TextFailure,
  type TextPiece,
  type TextRun,
} from "./book-text-record";
import type { BookTextStorage } from "./book-text-storage";

type Bound<K extends keyof BookTextStorage> = BookTextStorage[K] extends (bookId: string, ...rest: infer A) => infer R
  ? (...rest: A) => R
  : never;
/** The stored text of the book one extraction writes; the caller checks each write is still current. */
export type ExtractionStore = {
  [K in
    | "begin"
    | "putPieces"
    | "putOutcomes"
    | "pieceCuts"
    | "readPiece"
    | "resetChapters"
    | "putChapters"
    | "finalize"]: Bound<K>;
} & {
  /**
   * Store sections read before the run was stopped, so a resumed run does not
   * read them again. Admitted after the stop, but never once the source
   * changed or the run's generation was replaced.
   */
  keepPieces: Bound<"putPieces">;
};

export type ExtractionOptions = {
  bookId: string;
  contentVersion: string;
  /** Start a new generation instead of resuming the stored one. */
  reset: boolean;
  /** The book's chapter map (`chapterMapFor`): the reader's chapters are the text's chapters. */
  chapters: ChapterMap;
  signal: AbortSignal;
  store: ExtractionStore;
  readSection?(read: () => Promise<string>): Promise<string>;
  /** Room for the reader between the steps of cutting chapters. */
  pace?(): Promise<void>;
  progress(snapshot: BookTextSnapshot): void;
  warn(message: string, error: unknown): void;
};

/** Sections or chapters stored per write, unless their text fills a write first. */
const ITEMS_PER_WRITE = 32;
const UNITS_PER_WRITE = 512 * 1024;

/**
 * Read a book's sections into its stored text, then cut and publish its
 * chapters. Each section is stored as it is read and then dropped, so a run
 * holds one section's text at a time and a stopped run resumes where it
 * stopped; chapters are then cut from the stored sections one at a time.
 * Section reads and writes have independent outcomes; only successful
 * sections are reused.
 */
export async function extractBookText(book: FoliateBook, options: ExtractionOptions): Promise<TextRun> {
  const { bookId, contentVersion, signal, store } = options;
  const sections = book.sections ?? [];
  const required = sections.flatMap((section, index) => (section.linear === "no" ? [] : [index]));
  const navigation = navigationState(book);
  const deferredNavigation = navigation === "deferred";
  const begun = await store.begin({ contentVersion, sectionCount: sections.length, required, reset: options.reset });
  signal.throwIfAborted();
  if (textComplete(begun.run)) {
    options.progress(snapshotFromRun(bookId, begun.run));
    return begun.run;
  }
  const { generation } = begun.run;
  const done = new Set(begun.done);
  const failures = new Map<number, string>();
  const unsupported: number[] = [];
  let hasText = begun.run.hasText;
  const run = (): TextRun => ({
    ...begun.run,
    completed: done.size,
    failures: [...failures].map(([sectionIndex, code]): TextFailure => ({ sectionIndex, code })),
    unsupported: [...unsupported],
    hasText,
    finalized: false,
    chapterCount: 0,
  });
  const progress = () => options.progress({ ...snapshotFromRun(bookId, run()), status: "preparing", chapterCount: 0 });
  // Every TOC target becomes an anchor into the text; the chapter map's starts
  // cut it into chapters. Targets in skipped (non-linear) sections are dropped.
  const place = (index: number, href: string) => `${index}\n${href}`;
  const chapterTitles = new Map(
    options.chapters.chapters.map((chapter) => [place(chapter.target.index, chapter.href), chapter.title]),
  );
  const isRequired = new Set(required);
  const targets = new Map<number, { href: string; title?: string; start: boolean; target: ResolvedNavigation }[]>();
  for (const entry of options.chapters.entries) {
    if (!isRequired.has(entry.target.index)) continue;
    const key = place(entry.target.index, entry.href);
    const start = chapterTitles.has(key);
    const group = targets.get(entry.target.index) ?? [];
    group.push({
      href: entry.href,
      title: start ? chapterTitles.get(key) || undefined : undefined,
      start,
      target: entry.target,
    });
    targets.set(entry.target.index, group);
    // One TOC entry per place starts its chapter; a duplicate stays an anchor.
    chapterTitles.delete(key);
  }

  let pending: TextPiece[] = [];
  let pendingUnits = 0;
  let outcomesChanged = false;
  const write = async () => {
    signal.throwIfAborted();
    if (pending.length) await store.putPieces(generation, pending);
    pending = [];
    pendingUnits = 0;
    if (outcomesChanged) await store.putOutcomes(generation, run().failures, [...unsupported]);
    outcomesChanged = false;
  };
  let consecutiveFailures = 0;
  progress();
  /** Read every required section not read yet, storing them in batches. */
  const readSections = async () => {
    for (const index of required) {
      signal.throwIfAborted();
      if (done.has(index)) continue;
      const section = sections[index]!;
      if (typeof section.getText !== "function" && typeof section.createDocument !== "function") {
        unsupported.push(index);
        outcomesChanged = true;
        progress();
        continue;
      }
      try {
        const cuts: PieceCuts = { starts: [], anchors: [] };
        const piece: TextPiece = {
          sectionIndex: index,
          ...(section.id == null ? {} : { href: String(section.id) }),
          text: "",
          cuts,
          layout: { blocks: [] },
        };
        const read = async () => {
          // Keep source text offsets until all anchor ranges have been measured.
          // Normalizing first would move every boundary after whitespace runs.
          // A chapter whose file is missing or damaged is read: it has no words, and
          // never will. The other chapters are not kept from the reader for it.
          const doc = section.getText ? undefined : ((await sectionDocument(section)) ?? undefined);
          const raw = doc?.body?.textContent ?? (section.getText ? await section.getText(signal) : "");
          if (doc?.body) {
            const { blocks, headings } = readSectionBlocks(doc.body);
            piece.layout = headings.length ? { blocks, headings } : { blocks };
          } else {
            piece.layout = { blocks: pageTextBlocks(raw) };
            const heading = pageHeadingOf(raw);
            if (heading) cuts.pageHeading = heading;
          }
          // Navigation left to this pass is rebuilt from the headings, once every section is read.
          if (doc && deferredNavigation) piece.outline = readSectionOutline(doc);
          try {
            // The branch `searchContentSection` takes: a section's document when it has one.
            const source = doc ?? (section.getText && section.createDocument ? await sectionDocument(section) : null);
            piece.searchIndex = source
              ? await documentSearchIndex(source, signal)
              : await plainSearchIndex(raw, signal);
          } catch (error) {
            // Without its index the section is searched like any other; only the skip is lost.
            signal.throwIfAborted();
            options.warn("Folding a section for search failed", error);
          }
          const points = targets.get(index) ?? [];
          const offsets = doc?.body ? anchorOffsets(doc, points, options.warn) : points.map(() => 0);
          for (const [position, point] of points.entries()) {
            const at = { offset: offsets[position]!, href: point.href };
            cuts.anchors.push(at);
            if (point.start) cuts.starts.push({ ...at, title: point.title });
          }
          return raw;
        };
        piece.text = options.readSection ? await options.readSection(read) : await read();
        signal.throwIfAborted();
        hasText ||= piece.text.trim().length > 0;
        pending.push(piece);
        pendingUnits += piece.text.length;
        done.add(index);
        consecutiveFailures = 0;
      } catch (error) {
        signal.throwIfAborted();
        options.warn("Book text section failed", error);
        failures.set(index, errorCode(error) ?? "library/text-extraction-failed");
        outcomesChanged = true;
        consecutiveFailures++;
      }
      progress();
      if (pending.length >= ITEMS_PER_WRITE || pendingUnits >= UNITS_PER_WRITE || consecutiveFailures >= 5)
        await write();
      if (consecutiveFailures >= 5) break;
    }
    await write();
  };
  // A pause or cancellation keeps the sections read so far at once, before a
  // resumed run begins; the section in flight is read again.
  const keep = () => {
    if (!pending.length) return;
    store.keepPieces(generation, pending).catch((error: unknown) => {
      const code = errorCode(error);
      if (code !== "reader/stale-location" && code !== "library/book-not-found")
        options.warn("Keeping the sections read before a stop failed", error);
    });
  };
  signal.addEventListener("abort", keep, { once: true });
  try {
    await readSections();
  } finally {
    signal.removeEventListener("abort", keep);
  }
  signal.throwIfAborted();
  // Partial chapters could renumber subsequent chapter references on retry.
  // Do not publish them into Agent/digest/index consumers before completion.
  if (!sectionsComplete(run())) {
    const result = run();
    options.progress(snapshotFromRun(bookId, result));
    return result;
  }
  const published = await cutChapters(book, options, generation, { navigation, deferredNavigation, sections });
  signal.throwIfAborted();
  options.progress(snapshotFromRun(bookId, published));
  return published;
}

/**
 * Where each navigation target lies in a section's text: the length of the
 * text before it, as `Range.toString()` of the body up to it would count. A
 * target that opens a chapter counts from the start of its chapter block. One
 * walk of the document measures every target.
 *
 * Contents that point to a place the file does not have are common, and tell
 * nothing of where the chapter begins: the reader goes to the start of the
 * file for it. Its text stays with the entry before it in the same file, or,
 * without one, begins with the file.
 */
function anchorOffsets(
  doc: Document,
  points: readonly { href: string; start: boolean; target: ResolvedNavigation }[],
  warn: ExtractionOptions["warn"],
): number[] {
  const body = doc.body!;
  const missing: number[] = [];
  const offsets = points.map(() => 0);
  // What to measure, by node: before it, at an offset into its text, or at its end.
  const before = new Map<Node, number[]>();
  const within = new Map<Node, { id: number; offset: number }[]>();
  const after = new Map<Node, number[]>();
  const add = <T>(map: Map<Node, T[]>, node: Node, value: T) => {
    const list = map.get(node);
    if (list) list.push(value);
    else map.set(node, [value]);
  };
  for (const [id, point] of points.entries()) {
    const anchor = typeof point.target.anchor === "function" ? point.target.anchor(doc) : point.target.anchor;
    if (anchor == null && point.href.includes("#")) missing.push(id);
    if (!anchor || typeof anchor === "number" || anchor === body || anchor === doc.documentElement) continue;
    const node = "startContainer" in anchor ? anchor.startContainer : (anchor as Node);
    const block = point.start ? readerChapterBlock(node) : null;
    if (block && block !== body) add(before, block as Node, id);
    else if (!("startContainer" in anchor)) add(before, node, id);
    else if (node.nodeType === 3 || node.nodeType === 4) add(within, node, { id, offset: anchor.startOffset });
    else {
      const child = node.childNodes[anchor.startOffset];
      if (child) add(before, child, id);
      else add(after, node, id);
    }
  }
  const settle = () => {
    for (const id of missing) offsets[id] = offsets[id - 1] ?? 0;
    if (missing.length)
      warn(
        "Contents name places their file does not have",
        new Error(missing.map((id) => points[id]!.href).join(", ")),
      );
    return offsets;
  };
  if (!before.size && !within.size && !after.size) return settle();
  // Depth-first over the body in document order, counting text as `Range.toString` does.
  let length = 0;
  let node: Node | null = body;
  while (node) {
    for (const id of before.get(node) ?? []) offsets[id] = length;
    if (node.nodeType === 3 || node.nodeType === 4) {
      for (const { id, offset } of within.get(node) ?? []) offsets[id] = length + offset;
      length += node.nodeValue?.length ?? 0;
    }
    if (node.firstChild) {
      node = node.firstChild;
      continue;
    }
    // Leave finished nodes, measuring their ends, until one has a next sibling.
    let next: Node | null = node;
    while (next) {
      for (const id of after.get(next) ?? []) offsets[id] = length;
      if (next === body) {
        next = null;
        break;
      }
      if (next.nextSibling) {
        next = next.nextSibling;
        break;
      }
      next = next.parentNode;
    }
    node = next;
  }
  return settle();
}

/** The serializable part of a navigation tree. */
function navigationItems(items: readonly TOCItem[]): NavigationItem[] {
  return items.map((item) => ({
    label: item.label ?? "",
    href: item.href ?? "",
    ...(item.subitems?.length ? { subitems: navigationItems(item.subitems) } : {}),
  }));
}

/**
 * Navigation too large to rebuild as the book opened, rebuilt from the headings
 * collected while reading: chapters are re-cut by a chapter map of the rebuilt
 * navigation, anchored at the headings' recorded offsets, and the navigation is
 * kept for the next opening. Null when no navigation could be rebuilt.
 */
async function rebuiltNavigationCuts(
  book: FoliateBook,
  rows: readonly PieceCutsRow[],
): Promise<{ cuts: Map<number, PieceCuts>; outline: NavigationItem[] } | null> {
  const outlines = new Map(rows.map((row) => [row.sectionIndex, row.outline ?? null]));
  const toc = await navigationFromOutlines(book, outlines);
  if (!toc || !book.resolveHref) return null;
  const map = await buildChapterMap({ toc, sections: book.sections, resolveHref: book.resolveHref.bind(book) });
  const byIndex = new Map(rows.map((row) => [row.sectionIndex, row]));
  const cuts = new Map<number, PieceCuts>(rows.map((row) => [row.sectionIndex, { starts: [], anchors: [] }]));
  const place = (index: number, href: string) => `${index}\n${href}`;
  const titles = new Map(map.chapters.map((chapter) => [place(chapter.target.index, chapter.href), chapter.title]));
  for (const entry of map.entries) {
    const row = byIndex.get(entry.target.index);
    const cut = cuts.get(entry.target.index);
    if (!row || !cut) continue;
    const id = entry.href.includes("#") ? entry.href.slice(entry.href.indexOf("#") + 1) : null;
    const offset = (id && row.outline?.headings.find((heading) => heading.id === id)?.offset) || 0;
    cut.anchors.push({ offset, href: entry.href });
    const key = place(entry.target.index, entry.href);
    if (titles.has(key)) {
      cut.starts.push({ offset, href: entry.href, title: titles.get(key) || undefined });
      titles.delete(key);
    }
  }
  return { cuts, outline: navigationItems(toc) };
}

/** Chapter starts and a navigable outline from headings found on the pages. PDF hrefs are
 * explicit destinations: `[pageIndex]`. Null when the pages hold no outline. */
function pageHeadingCuts(
  rows: readonly PieceCutsRow[],
  sectionCount: number,
): { cuts: Map<number, PieceCuts>; outline: NavigationItem[] } | null {
  const pages: ({ offset: number; label: string } | null)[] = Array.from({ length: sectionCount }, () => null);
  for (const row of rows) pages[row.sectionIndex] = row.cuts.pageHeading ?? null;
  const headings = pageHeadingsFrom(pages);
  if (!headings.length) return null;
  const cuts = new Map(
    rows.map((row): [number, PieceCuts] => [
      row.sectionIndex,
      { starts: [...row.cuts.starts], anchors: [...row.cuts.anchors] },
    ]),
  );
  const outline: NavigationItem[] = [];
  for (const { page, offset, label } of headings) {
    const cut = cuts.get(page);
    if (!cut) continue;
    const href = JSON.stringify([page]);
    cut.starts.push({ offset, href, title: label });
    cut.anchors.push({ offset, href });
    outline.push({ label, href });
  }
  return { cuts, outline };
}

async function cutChapters(
  book: FoliateBook,
  options: ExtractionOptions,
  generation: string,
  context: {
    navigation: ReturnType<typeof navigationState>;
    deferredNavigation: boolean;
    sections: NonNullable<FoliateBook["sections"]>;
  },
): Promise<TextRun> {
  const { signal, store } = options;
  const pageText = context.sections.some((section) => typeof section.getText === "function");
  const rows = await store.pieceCuts(generation, context.deferredNavigation);
  signal.throwIfAborted();
  let cuts = new Map(rows.map((row) => [row.sectionIndex, row.cuts]));
  let outline: NavigationItem[] | null = null;
  // A paged book without an outline: recover one from its page headings.
  if (pageText && !options.chapters.entries.length) {
    const recovered = pageHeadingCuts(rows, context.sections.length);
    if (recovered) ({ cuts, outline } = recovered);
  } else if (context.deferredNavigation) {
    const rebuilt = await rebuiltNavigationCuts(book, rows);
    if (rebuilt) ({ cuts, outline } = rebuilt);
  }
  // Navigation the opening repaired or rebuilt is kept for the next opening.
  else if (context.navigation !== "source" && book.toc?.length) outline = navigationItems(book.toc);
  signal.throwIfAborted();
  const language = book.metadata?.language;
  const cutter = new ChapterCutter(
    [...cuts.values()].some((cut) => cut.starts.length > 0),
    context.sections.some((section) => typeof section.getText === "function"),
    Array.isArray(language) ? language[0] : language,
  );
  await store.resetChapters(generation);
  let pending: { index: number; chapter: ExtractedChapter }[] = [];
  let pendingUnits = 0;
  let count = 0;
  const write = async (all = false) => {
    for (const chapter of cutter.take()) {
      pending.push({ index: count++, chapter });
      pendingUnits += chapter.text.length;
    }
    if (pending.length && (all || pending.length >= ITEMS_PER_WRITE || pendingUnits >= UNITS_PER_WRITE)) {
      signal.throwIfAborted();
      await store.putChapters(generation, pending);
      pending = [];
      pendingUnits = 0;
    }
  };
  for (const row of rows) {
    signal.throwIfAborted();
    await options.pace?.();
    const piece = await store.readPiece(generation, row.sectionIndex);
    if (!piece) throw new AppError("reader/stale-location", "A stored section disappeared while chapters were cut");
    cutter.add(piece, cuts.get(row.sectionIndex) ?? piece.cuts);
    await write();
  }
  cutter.finish();
  await write(true);
  signal.throwIfAborted();
  return store.finalize(generation, count, outline);
}

type Slice = { piece: TextPiece; start: number; end: number };

/**
 * Logical chapters follow the chapter map's starts across spine files. A spine
 * boundary is never a chapter boundary when a navigable TOC exists. Each
 * chapter keeps the section slices it was built from and the layout of its
 * text: a block begins wherever a section's block does, and wherever a slice
 * does. Sections are added in reading order; a chapter is cut once the next
 * one starts, and only the sections of the chapter being cut are held.
 */
class ChapterCutter {
  private ready: ExtractedChapter[] = [];
  private current: {
    title?: string;
    hrefs: string[];
    slices: Slice[];
    first: number;
    last: number;
    chars: number;
  } | null = null;
  constructor(
    private readonly hasToc: boolean,
    private readonly pageText: boolean,
    private readonly locale?: string,
  ) {}

  /** Chapters cut so far, each handed over once. */
  take(): ExtractedChapter[] {
    const ready = this.ready;
    this.ready = [];
    return ready;
  }

  add(piece: TextPiece, cuts: PieceCuts): void {
    const open = this.current;
    if (!this.hasToc && open && (!this.pageText || open.last - open.first >= 7 || open.chars >= 16_000)) this.flush();
    const starts = [...cuts.starts].sort((a, b) => a.offset - b.offset);
    const offsets = [...new Set([0, ...starts.map((start) => start.offset)])];
    for (const [position, offset] of offsets.entries()) {
      const end = offsets[position + 1] ?? piece.text.length;
      const start = starts.find((start) => start.offset === offset);
      if (start) this.flush();
      const current = (this.current ??= {
        title: start?.title,
        hrefs: start ? [start.href] : [],
        slices: [],
        first: piece.sectionIndex,
        last: piece.sectionIndex,
        chars: 0,
      });
      if (offset === 0 && piece.href) current.hrefs.push(piece.href);
      current.hrefs.push(
        ...cuts.anchors
          .filter(
            (anchor) =>
              anchor.offset >= offset &&
              (anchor.offset < end || (position === offsets.length - 1 && anchor.offset === end)),
          )
          .map((anchor) => anchor.href),
      );
      current.slices.push({ piece, start: offset, end });
      current.last = piece.sectionIndex;
      current.chars += end - offset;
    }
  }

  finish(): void {
    this.flush();
  }

  private flush(): void {
    const current = this.current;
    if (!current) return;
    this.current = null;
    // Where each slice begins in the joined text, then its blocks and headings there.
    let joined = "";
    const bases = current.slices.map((slice) => {
      const base = joined.length ? joined.length + 1 : 0;
      joined += (joined.length ? " " : "") + slice.piece.text.slice(slice.start, slice.end);
      return base;
    });
    const within = (slice: Slice, offset: number) => offset >= slice.start && offset < slice.end;
    const blockMarks = current.slices.flatMap((slice, index) => [
      bases[index]!,
      ...slice.piece.layout.blocks
        .filter((offset) => within(slice, offset))
        .map((offset) => bases[index]! + offset - slice.start),
    ]);
    const headingMarks = current.slices.flatMap((slice, index) =>
      (slice.piece.layout.headings ?? [])
        .filter((heading) => within(slice, heading.offset))
        .map((heading) => ({ mark: bases[index]! + heading.offset - slice.start, level: heading.level })),
    );
    const { text, at } = collapseText(joined, [
      ...bases,
      ...blockMarks,
      ...headingMarks.map((heading) => heading.mark),
    ]);
    // Preserve short titled sections too: silently dropping them renumbers the TOC.
    if (!text || (!this.hasToc && text.length < 40)) return;
    const pages =
      current.first === current.last ? `Page ${current.first + 1}` : `Pages ${current.first + 1}-${current.last + 1}`;
    const blocksFrom = bases.length;
    const headingsFrom = blocksFrom + blockMarks.length;
    this.ready.push({
      title: current.title ?? (this.pageText ? pages : undefined),
      text,
      hrefs: [...new Set(current.hrefs)],
      layout: buildChapterLayout(text, at.slice(blocksFrom, headingsFrom), {
        unit: this.pageText ? "page" : "paragraph",
        headings: headingMarks.map((heading, index) => ({ offset: at[headingsFrom + index]!, level: heading.level })),
        locale: this.locale,
      }),
      sources: current.slices.map((slice, index) => ({
        sectionIndex: slice.piece.sectionIndex,
        start: slice.start,
        end: slice.end,
        at: at[index]!,
      })),
    });
  }
}
