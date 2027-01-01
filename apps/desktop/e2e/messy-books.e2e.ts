/**
 * Books that are not what their format says, in the app itself: imported by the
 * native reader of packages, opened by the native reader of archives, laid out
 * by the system's webview. Every kind of mess of `messy-book.ts` is in one of
 * these books, and each book's pages are turned to the last and back. The same
 * walk runs over random books in Chrome (`test:runtime messy-books`).
 */
import { afterAll, beforeAll, beforeEach, describe, expect as assert } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import {
  EXTRAS,
  FILE_FAULTS,
  type FileFault,
  markOf,
  type MessyBook,
  type MessyChapter,
  messyEpub,
  PACKAGE_FAULTS,
  type PackageFault,
  readableMarks,
  SOUND_CHAPTER,
  type Style,
  styledChapter,
  STYLES,
  type Wrap,
  WRAPS,
} from "../../web/tests/helpers/messy-book";
import { chooseAppearance, closeAppearance, openAppearance } from "./appearance";
import { launchReadAware, REPO_ROOT } from "./readaware";
import {
  bookPage,
  closeSettings,
  coverOf,
  leaveReader,
  openBook,
  openSettings,
  showReaderControls,
  textStored,
} from "./ui";

const UNREADABLE = /^This part’s file is missing or damaged/;
const keys = <T extends string>(table: Record<T, string>) => Object.keys(table) as T[];

/** What `book-walk-page.ts` leaves on the window. */
type WalkingWindow = {
  walkOpenBook(options: {
    words: string[];
    budgetMs: number;
  }): Promise<{ pages: number; problems: unknown[]; unfinished: boolean }>;
};

/** A chapter short enough that a book of forty of them is turned through in seconds. */
const chapter = (mess: Partial<MessyChapter>): MessyChapter => ({
  ...SOUND_CHAPTER,
  paragraphs: 5,
  length: 260,
  ...mess,
});

/** What a chapter of its own can show. What the package is accused of takes a book each. */
const CHAPTERS: Record<string, MessyChapter[]> = {
  "Files of every kind": keys<FileFault>(FILE_FAULTS).flatMap((fault) => [chapter({ fault }), chapter({})]),
  "Stylesheets of every kind": keys<Style>(STYLES).map((style) => chapter(styledChapter(style))),
  "Texts of every kind": [
    ...keys<Wrap>(WRAPS).map((wrap) => chapter({ wrap })),
    ...EXTRAS.map((extra) => chapter({ extras: [extra] })),
    chapter({ toc: ["start", "middle", "nowhere", "inline"] }),
  ],
};
const BOOKS: MessyBook[] = [
  ...Object.entries(CHAPTERS).map(([title, chapters]) => ({ title, faults: [], chapters })),
  ...keys<PackageFault>(PACKAGE_FAULTS).map((fault) => ({
    title: `Package ${fault}`,
    faults: [fault],
    chapters: [chapter({}), chapter({}), chapter({})],
  })),
];

describe("books that are not what their format says", () => {
  let app: LaunchedApp;
  let walker: string;
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-messy-"));

  beforeAll(async () => {
    const library = BOOKS.map((book, index) => {
      const file = join(files, `book-${index}.epub`);
      writeFileSync(file, messyEpub(book));
      return file;
    });
    const built = await Bun.build({
      entrypoints: [join(REPO_ROOT, "apps/web/tests/helpers/book-walk-page.ts")],
      format: "iife",
    });
    walker = await built.outputs[0]!.text();
    // The damaged and missing files are this file's subject, and the log says which they are.
    app = await launchReadAware({ library, errors: [/cannot be read/] });
    // A thousand pages are turned here, and none of it is about how they slide.
    const settings = await openSettings(app, "Appearance");
    await settings.getByRole("switch", { name: "Reduce motion" }).click();
    await closeSettings(app);
  }, 300_000);
  afterAll(async () => {
    await app?.close();
    rmSync(files, { recursive: true, force: true });
  });
  beforeEach(() => leaveReader(app));

  /** Turns every page of the open book, and back; the walk's complaints. */
  const walk = async (book: MessyBook) => {
    await app.evaluate(`(() => { ${walker} })()`);
    const { pages, problems, unfinished } = await app.evaluate(
      (options) => (window as unknown as WalkingWindow).walkOpenBook(options),
      { words: readableMarks(book), budgetMs: 100_000 },
      { timeout: 120_000 },
    );
    assert({ title: book.title, problems, unfinished }).toEqual({ title: book.title, problems: [], unfinished: false });
    assert(pages).toBeGreaterThan(1);
  };
  const setMode = async (mode: "Scroll" | "Single Page") => {
    await openAppearance(app, "Page");
    await chooseAppearance(app, "Reading Mode", mode);
    await closeAppearance(app);
  };

  test("each is on the shelf under its title", async () => {
    for (const { title, faults } of BOOKS)
      await expect(
        coverOf(app, faults.includes("bareAmpersand") ? new RegExp(`^${title} & Sons\\s©`) : title),
      ).toBeVisible();
  });

  /** The package with a bare `&` has more to its title than it was given. */
  const open = (title: string) => openBook(app, new RegExp(`^${title}`));

  for (const book of BOOKS)
    test(`“${book.title}” is turned to its last page and back`, async () => {
      await open(book.title);
      await walk(book);
    }, 150_000);

  for (const title of Object.keys(CHAPTERS))
    test(`“${title}” is scrolled to its end and back`, async () => {
      const book = BOOKS.find((each) => each.title === title)!;
      await open(title);
      await setMode("Scroll");
      try {
        await walk(book);
      } finally {
        await setMode("Single Page");
      }
    }, 150_000);

  test("the keys turn past a chapter that is not there, which says so, to the page after the last", async () => {
    await open("Files of every kind");
    await app.evaluate(() =>
      document.querySelector<HTMLElement & { goTo(index: number): Promise<void> }>("foliate-view")!.goTo(0),
    );
    const notice = bookPage(app).getByText(UNREADABLE);
    await expect(async () => {
      if (!(await notice.first().isVisible())) await app.keyboard.press("ArrowRight");
      await expect(notice.first()).toBeInViewport({ timeout: 300 });
    }).toPass({ timeout: 20_000 });
    await app.keyboard.press("ArrowRight");
    await expect(bookPage(app).getByText(markOf(1, 0))).toBeInViewport();
  });

  test("the words after a damaged chapter are found, and the text is there for the companion", async () => {
    await open("Files of every kind");
    await textStored(app, "Files of every kind");
    await showReaderControls(app);
    await app.getByRole("button", { name: "Search this book" }).click();
    const last = CHAPTERS["Files of every kind"]!.length - 1;
    await app.getByRole("searchbox", { name: "Search this book" }).fill(markOf(last, 2));
    await expect(app.getByRole("button", { name: new RegExp(markOf(last, 2)) })).toBeVisible();
    await app.keyboard.press("Escape");
  });
});
