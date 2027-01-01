/** A book opened as the reader opens it, and turned from cover to cover: what the suites of messy books share. */
import type { View } from "@foliate/view";
import {
  chapterMapFor,
  createFoliateView,
  type FoliateEnterLayoutDetail,
  type FoliateLoadDetail,
} from "@/features/reader/lib/foliate-engine";
import { parseBookFile } from "@/features/reader/lib/parse-book";
import {
  markReaderChapterStarts,
  markReaderHangingLines,
  markReaderInlineMedia,
  markReaderScript,
  normalizeReaderTextSizes,
  readerChapterStarts,
} from "@/features/reader/lib/reader-document-layout";
import { ensureUsableToc } from "@/features/reader/lib/toc-synthesis";
import {
  buildReaderContentCss,
  layoutForReadingMode,
  readerLayoutAttributes,
} from "@/features/settings/lib/reader-css";
import { DEFAULT_READER_SETTINGS } from "@/features/settings/lib/reader-settings";
import { BUILTIN_READER_PALETTES } from "@/features/settings/lib/reader-theme";
import { walkBook } from "@tests/helpers/book-walk";
import { within } from "@tests/helpers/walking";

/** How long a book may take to show its first page, beside all the others. */
const OPENING_MS = 30_000;

export const MODES = ["paginated-double", "paginated-single", "scroll"] as const;
export const WIDE = { width: 1280, height: 844 };
export const NARROW = { width: 820, height: 560 };

export type Reading = { mode: (typeof MODES)[number]; width: number; height: number };

/** The file could not be opened as a book, and said so. */
export class NotOpened extends Error {}

/** Throws the walk's complaints, if it has any; `NotOpened` when there was no book to walk. */
export async function readThrough(
  file: File,
  { mode, width, height }: Reading,
  words: readonly string[],
): Promise<void> {
  const book = await within(parseBookFile(file), OPENING_MS).catch((cause: unknown) => {
    throw new NotOpened(cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause), { cause });
  });
  const view = await createFoliateView();
  view.style.cssText = `display:block;position:fixed;left:0;top:0;width:${width}px;height:${height}px;opacity:0;z-index:-1`;
  document.body.append(view);
  try {
    await ensureUsableToc(book);
    const starts = readerChapterStarts(book, await chapterMapFor(book));
    view.addEventListener("load", (event) => {
      const { doc, index } = (event as CustomEvent<FoliateLoadDetail>).detail;
      markReaderChapterStarts(doc, index, starts);
      markReaderInlineMedia(doc);
      markReaderScript(doc);
    });
    view.addEventListener("enter-layout", (event) => {
      const { doc, content } = (event as CustomEvent<FoliateEnterLayoutDetail>).detail;
      normalizeReaderTextSizes(doc, content);
      markReaderHangingLines(doc, content);
    });
    await view.open(book);
    const renderer = view.renderer;
    if (!renderer) throw new Error("The book has no renderer");
    renderer.unreadableText = "This chapter cannot be read.";
    const { flow, maxColumnCount } = layoutForReadingMode(mode);
    if ("setChapterStarts" in renderer) {
      renderer.setChapterStarts(starts);
      const settings = { ...DEFAULT_READER_SETTINGS, fontFamily: "system:serif" as const, readingMode: mode };
      renderer.setLayoutAttributes({
        flow,
        "max-column-count": String(maxColumnCount),
        ...readerLayoutAttributes(settings, mode, width, width > height ? maxColumnCount : 1, height),
      });
      renderer.setStyles(buildReaderContentCss(settings, { palette: BUILTIN_READER_PALETTES.warm }));
    } else renderer.setLayout(flow, maxColumnCount);
    await within((view as unknown as View).init(), OPENING_MS);
    const walk = await walkBook(view as unknown as View, { words });
    if (walk.problems.length)
      throw new Error(walk.problems.map(({ kind, message }) => `${kind}: ${message}`).join("\n"));
  } finally {
    await within(view.close(), OPENING_MS);
    view.remove();
    await book.destroy?.();
  }
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
