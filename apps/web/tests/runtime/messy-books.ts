/**
 * Books whose files are not what they should be, read from cover to cover in a
 * real layout engine: whatever is wrong with a book, its pages turn to the last
 * and back to the first, and what it has to read is on one of them.
 *
 * The books are random (`messy-book-arbitrary.ts`), opened through the app's
 * own parser and engine, and walked by `book-walk.ts`. A failure prints its
 * seed and its shrunk book, which goes into `KNOWN_MESSY_BOOKS`. `--cases=`
 * runs longer and `--seed=` runs the same books again.
 */
import fc from "fast-check";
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
  markReaderInlineMedia,
  markReaderScript,
  markReaderHangingLines,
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
import { walkBook, within } from "@tests/helpers/book-walk";
import { describeMessyBook, eachMess, messyEpub, readableMarks, type MessyReading } from "@tests/helpers/messy-book";
import { messyReading } from "@tests/helpers/messy-book-arbitrary";
import { KNOWN_MESSY_BOOKS } from "@tests/helpers/known-messy-books";

type Result = { name: string; passed: boolean; details?: string };

/** Books read at the same time. A turn is mostly waiting, and one reader waits for no other. */
const READERS = 16;
const CASES = 64;
/** How long a book may take to show its first page, beside all the others. */
const OPENING_MS = 30_000;
const WIDE = { width: 1280, height: 844 };
const NARROW = { width: 820, height: 560 };

/** Opens the book as the reader does and turns every page of it. */
async function read({ book: messy, mode, width, height }: MessyReading): Promise<void> {
  const file = new File([messyEpub(messy)], "messy.epub", { type: "application/epub+zip" });
  const book = await parseBookFile(file);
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
    if (!renderer || !("setChapterStarts" in renderer)) throw new Error("The book is not laid out in pages");
    renderer.setChapterStarts(starts);
    renderer.unreadableText = "This chapter cannot be read.";
    const settings = { ...DEFAULT_READER_SETTINGS, fontFamily: "system:serif" as const, readingMode: mode };
    const { flow, maxColumnCount } = layoutForReadingMode(mode);
    renderer.setLayoutAttributes({
      flow,
      "max-column-count": String(maxColumnCount),
      ...readerLayoutAttributes(settings, mode, width, width > height ? maxColumnCount : 1, height),
    });
    renderer.setStyles(buildReaderContentCss(settings, { palette: BUILTIN_READER_PALETTES.warm }));
    await within((view as unknown as View).init(), OPENING_MS);
    const walk = await walkBook(view as unknown as View, { words: readableMarks(messy) });
    if (walk.problems.length)
      throw new Error(walk.problems.map(({ kind, message }) => `${kind}: ${message}`).join("\n"));
  } finally {
    await within(view.close(), OPENING_MS);
    view.remove();
    await book.destroy?.();
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const MODES = ["paginated-double", "paginated-single", "scroll"] as const;

/** Every kind of mess by itself in every mode, and the books that could not be read before; several at a time. */
export async function runMessyKinds(only: string | null): Promise<Result[]> {
  const kinds = [...eachMess()].flatMap(([name, book]) =>
    MODES.map((mode): [string, MessyReading] => [
      `${name} (${mode})`,
      { book, mode, ...(mode === "paginated-double" ? WIDE : NARROW) },
    ]),
  );
  const wanted = [...kinds, ...Object.entries(KNOWN_MESSY_BOOKS)].filter(([name]) => !only || name.includes(only));
  const next = wanted.values();
  const results: Result[] = [];
  await Promise.all(
    Array.from({ length: READERS }, async () => {
      for (const [name, reading] of next)
        try {
          await read(reading);
          results.push({ name, passed: true });
        } catch (error) {
          const details = `${messageOf(error)}\n${describeMessyBook(reading.book)}`;
          results.push({ name, passed: false, details });
        }
    }),
  );
  return results;
}

export async function runMessyBooks(env: { cases: string | null; seed: string | null }): Promise<Result[]> {
  const results: Result[] = [];
  const cases = env.cases ? Number(env.cases) : CASES;
  const seed = env.seed ? Number(env.seed) : Math.floor(Math.random() * 2 ** 31);
  // Each reader has books of its own. A seed given is one reader's, as its failure printed it.
  const seeds = env.seed ? [seed] : Array.from({ length: READERS }, (_, reader) => seed + reader);
  const outcomes = await Promise.all(
    seeds.map((own) =>
      fc.check(fc.asyncProperty(messyReading, read), {
        seed: own,
        numRuns: Math.ceil(cases / READERS),
        // A smaller book says more, and a minute of reading and looking for it is enough.
        interruptAfterTimeLimit: 50_000 * Math.max(1, cases / 256),
        markInterruptAsFailure: false,
      }),
    ),
  );
  const failures = outcomes.filter((outcome) => outcome.failed);
  results.push({
    name: `${cases} random messy books are read from cover to cover, and back`,
    passed: failures.length === 0,
    details: failures
      .map((outcome) => {
        const [found] = outcome.counterexample ?? [];
        return [
          `--seed=${outcome.seed} --cases=${cases}`,
          outcome.interrupted && !outcome.counterexample
            ? "Not one book was read in time"
            : messageOf(outcome.errorInstance),
          ...(found ? [describeMessyBook(found.book), JSON.stringify(found)] : []),
        ].join("\n");
      })
      .join("\n\n"),
  });
  return results;
}
