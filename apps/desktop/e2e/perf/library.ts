/** Libraries as they are after years: imported and lived in once per machine, and copied for each test. */
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { App } from "@ahpx/understudy";
import { strFromU8, unzipSync } from "fflate";
import { writeLibrary } from "../../sandbox/books";
import { launchReadAware, raBinary, REPO_ROOT, run } from "../readaware";
import { commitHistory } from "../seams";
import { PERF_CACHE } from "./books";
import { marks, sessions } from "./history";

/** Books in the large library: as many as readers have who report that the shelf is slow. */
export const LARGE_LIBRARY = 5_000;
/** Marks in the library with a history, over its first `MARKED_BOOKS` books. */
export const MARKS = 5_000;
const MARKED_BOOKS = 40;
/** Days with reading in it. */
const DAYS = 730;
/** Files handed to one `ra import`: a command line has a limited length. */
const BATCH = 1_000;

/**
 * A data directory for `launchReadAware({ data })`, made by `make` on first
 * use. It belongs to the `ra` that wrote it, so a build with another schema
 * makes its own.
 */
async function madeOnce(name: string, make: (dir: string) => Promise<void>): Promise<string> {
  const build = new Bun.CryptoHasher("sha256").update(readFileSync(raBinary())).digest("hex").slice(0, 12);
  const dir = join(PERF_CACHE, `${name}-${build}`);
  if (existsSync(dir)) return dir;
  // Under another name until complete, so a cut run is not taken for a library.
  const partial = `${dir}.${process.pid}`;
  mkdirSync(partial, { recursive: true });
  try {
    await make(partial);
    renameSync(partial, dir);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
  return dir;
}

/** A library of `count` books nobody has opened. */
export function largeLibrary(count = LARGE_LIBRARY): Promise<string> {
  return madeOnce(`library-${count}`, async (dir) => {
    const files = writeLibrary(PERF_CACHE, { count, chapters: 3, kilobytes: 6, megabytes: 0, seed: 1 });
    await run([raBinary(), "--data-dir", dir, "init"], REPO_ROOT);
    for (let at = 0; at < files.length; at += BATCH) {
      await run([raBinary(), "--data-dir", dir, "import", ...files.slice(at, at + BATCH)], REPO_ROOT);
    }
  });
}

/** The large library after two years of reading: thousands of marks, and sessions for every day. */
export function libraryWithHistory(): Promise<string> {
  return madeOnce("history", async (dir) => {
    const data = await largeLibrary();
    const listed = await run([raBinary(), "--data-dir", data, "books", "list", "--json"], REPO_ROOT);
    const ids = (JSON.parse(listed) as { books: { id: string }[] }).books.slice(0, MARKED_BOOKS).map(({ id }) => id);
    // The app itself writes the history, as it does for a reader.
    const app = await launchReadAware({ data, keepProfile: true });
    try {
      await commitHistory(app, marks(ids, MARKS));
      await commitHistory(app, sessions(ids, DAYS));
    } finally {
      await app.close();
    }
    cpSync(app.profile.dataDir, dir, { recursive: true });
    rmSync(app.profile.root, { recursive: true, force: true });
  });
}

/** Books that were all read here, so that their whole text is stored, and how long each is. */
export const READ_BOOKS = 300;
const READ_BOOK = { chapters: 20, kilobytes: 500, megabytes: 0, seed: 2 };

/**
 * A library of `READ_BOOKS` long books with their text stored, 150 million
 * characters in all, as after years of opening books. Opening them one by one
 * would take half an hour, so the text goes in through the same commands the
 * reader stores it with.
 */
export function libraryReadThrough(): Promise<string> {
  return madeOnce(`read-${READ_BOOKS}`, async (dir) => {
    const files = writeLibrary(PERF_CACHE, { count: READ_BOOKS, ...READ_BOOK });
    await run([raBinary(), "--data-dir", dir, "init"], REPO_ROOT);
    await run([raBinary(), "--data-dir", dir, "import", ...files], REPO_ROOT);
    const app = await launchReadAware({ data: dir, keepProfile: true });
    try {
      const books = await app.invoke<{ id: string; title: string }[]>("library_load");
      for (const { id, title } of books) await storeText(app, id, files[Number(title.slice(-5))]!);
    } finally {
      await app.close();
    }
    rmSync(dir, { recursive: true, force: true });
    cpSync(app.profile.dataDir, dir, { recursive: true });
    rmSync(app.profile.root, { recursive: true, force: true });
  });
}

/** Stores the text of the book in `file`, a chapter for each of its documents. */
async function storeText(app: App, bookId: string, file: string): Promise<void> {
  const bytes = readFileSync(file);
  const entries = unzipSync(new Uint8Array(bytes), { filter: ({ name }) => /chapter-\d+\.xhtml$/.test(name) });
  const texts = Array.from({ length: READ_BOOK.chapters }, (_, at) =>
    strFromU8(entries[`OEBPS/chapter-${at + 1}.xhtml`]!)
      .replace(/^[^]*<body>/, "")
      .replace(/<\/(?:p|h1)>/g, "\n")
      .replace(/<[^>]+>/g, "")
      .trim(),
  );
  const sections = texts.map((_, index) => index);
  const { run: text } = await app.invoke<{ run: { generation: string } }>("book_text_begin", {
    bookId,
    contentVersion: `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`,
    sectionCount: texts.length,
    required: sections,
    reset: false,
  });
  const { generation } = text;
  await app.invoke("book_text_put_pieces", {
    bookId,
    generation,
    folds: [],
    items: texts.map((text, sectionIndex) => ({
      sectionIndex,
      part: 0,
      text,
      done: {
        parts: 1,
        chars: text.length,
        href: `OEBPS/chapter-${sectionIndex + 1}.xhtml`,
        hasText: true,
        cuts: {},
        layout: { blocks: [0] },
        outline: null,
      },
    })),
  });
  await app.invoke("book_text_put_chapters", {
    bookId,
    generation,
    items: texts.map((text, chapterIndex) => ({
      chapterIndex,
      part: 0,
      text,
      done: {
        parts: 1,
        chars: text.length,
        title: `Chapter ${chapterIndex + 1}`,
        hrefs: [`OEBPS/chapter-${chapterIndex + 1}.xhtml`],
        sources: [{ sectionIndex: chapterIndex, start: 0, end: text.length, at: 0 }],
        blocks: 1,
        unit: "paragraph",
        layout: { paragraphs: [0], sentences: [0] },
      },
    })),
  });
  await app.invoke("book_text_finalize", { bookId, generation, chapterCount: texts.length, outline: null });
}
