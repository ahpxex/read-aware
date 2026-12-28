import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  backToShelf,
  bookPage,
  closeReaderPanel,
  expectJumpReturnToLeave,
  goTo,
  jumpReturn,
  openBook,
  openReaderPanel,
  readerPosition,
  showReaderControls,
  clickWords,
} from "./ui";

const CHAPTER_3 = /^Chapter 3\s*Bad Smells in Code$/;

/** Checks the top bar's page number until it agrees; it follows a turn once the page settles. */
function expectPage(app: LaunchedApp, check: (page: number) => void): Promise<void> {
  return expect(async () => check((await readerPosition(app)).page)).toPass();
}

describe("reading, annotating and coming back", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(() => app?.close());

  /** The page chapter 3 starts on, once the contents have taken the reader there. */
  let chapterPage = 0;
  const chapterHeading = () => bookPage(app).getByRole("heading", { name: CHAPTER_3 });

  test("opens the book at its first page", async () => {
    await openBook(app, BOOKS.refactoring.title);
    const { page, pages } = await readerPosition(app);
    await expect(app.getByRole("paragraph").filter({ hasText: BOOKS.refactoring.title })).toBeVisible();
    assert(page).toBe(1);
    assert(pages).toBeGreaterThan(100);
  });

  test("jumps to a chapter from the table of contents, and back", async () => {
    const contents = await openReaderPanel(app, "Table of contents");
    await contents.getByRole("button", { name: "Chapter 3 Bad Smells in Code", exact: true }).click();
    await expect(chapterHeading()).toBeInViewport();
    await expect(contents).not.toBeInViewport();
    await expectPage(app, (page) => assert(page).toBeGreaterThan(1));
    chapterPage = (await readerPosition(app)).page;

    // A jump offers the way back to where the reader was.
    await jumpReturn(app).getByRole("button", { name: "Back to page 1" }).click();
    await expect(chapterHeading()).not.toBeInViewport();
    await expectPage(app, (page) => assert(page).toBe(1));

    // Going back is itself a step of the reading history, which the history
    // shortcuts walk like a browser's: back to the chapter, forward to page 1.
    await app.keyboard.press("Alt+ArrowLeft");
    await expect(chapterHeading()).toBeInViewport();
    await expectPage(app, (page) => assert(page).toBe(chapterPage));
    await app.keyboard.press("Alt+ArrowRight");
    await expect(chapterHeading()).not.toBeInViewport();
    await expectPage(app, (page) => assert(page).toBe(1));
    await app.keyboard.press("Alt+ArrowLeft");
    await expect(chapterHeading()).toBeInViewport();
    await expectPage(app, (page) => assert(page).toBe(chapterPage));
  });

  test("the way back from a jump leaves the page by itself, and returns with the controls", async () => {
    // Back to page 1 as a reader goes, so that the jump is one of its own.
    await showReaderControls(app);
    await app.getByRole("slider", { name: "Reading position" }).press("Home");
    await expectPage(app, (page) => assert(page).toBe(1));
    const contents = await openReaderPanel(app, "Table of contents");
    await contents.getByRole("button", { name: "Chapter 3 Bad Smells in Code", exact: true }).click();
    await expect(chapterHeading()).toBeInViewport();
    await expectJumpReturnToLeave(app);
    await expect(chapterHeading()).toBeInViewport();
    // The controls bring it back for as long as it is worth something.
    const back = app.getByRole("button", { name: "Back to shelf" });
    if (await back.isVisible()) {
      await app.keyboard.press(" ");
      await expect(back).toHaveCount(0);
    }
    await showReaderControls(app);
    await expect(jumpReturn(app).getByRole("button", { name: "Back to page 1" })).toBeVisible();
    await jumpReturn(app).getByRole("button", { name: "Stay here" }).click();
    await expect(jumpReturn(app)).toHaveCount(0);
  });

  test("turns pages with the keyboard", async () => {
    await app.keyboard.press("ArrowRight");
    await expect(chapterHeading()).not.toBeInViewport();
    await expectPage(app, (page) => assert(page).toBeGreaterThan(chapterPage));
    await app.keyboard.press("ArrowLeft");
    await expect(chapterHeading()).toBeInViewport();
    await expectPage(app, (page) => assert(page).toBe(chapterPage));
  });

  test("searches the book", async () => {
    await showReaderControls(app);
    await app.getByRole("button", { name: "Search this book" }).click();
    const query = app.getByRole("searchbox", { name: "Search this book" });
    await query.fill("Grandma Beck");
    await query.press("Enter");
    await expect(app.getByText("Text · 1", { exact: true })).toBeVisible({ timeout: 20_000 });
    const hit = app.getByRole("button", { name: "— Grandma Beck, discussing child-rearing philosophy" });
    await hit.click();
    await expect(bookPage(app).getByText(/Grandma Beck, discussing child-rearing philosophy/)).toBeInViewport();
    await app.keyboard.press("Escape");
    await expect(query).toHaveCount(0);
  });

  test("bookmarks the page", async () => {
    await showReaderControls(app);
    await app.getByRole("button", { name: "Bookmark this page" }).click();
    await expect(app.getByText("Bookmark added", { exact: true })).toBeVisible();
    const notes = await openReaderPanel(app, "Notes");
    // One bookmark, filed under the chapter. Its own name is the TOC entry of
    // the page as first laid out, which a late reflow can leave stale (below).
    await expect(notes.getByRole("button", { name: /^Actions for “/ })).toHaveCount(1);
    await expect(
      notes
        .getByRole("paragraph")
        .filter({ hasText: /^Chapter 3 Bad Smells in Code$/ })
        .first(),
    ).toBeVisible();
    await closeReaderPanel(app, "Notes");
  });

  test("names a bookmark after the section its page shows", async () => {
    const notes = await openReaderPanel(app, "Notes");
    await expect(notes.getByRole("button", { name: "Actions for “Chapter 3 Bad Smells in Code”" })).toBeVisible();
    await closeReaderPanel(app, "Notes");
  });

  test("highlights a selected phrase", async () => {
    await bookPage(app).getByText("by Kent Beck and Martin Fowler").selectText({ text: "Kent Beck" });
    await app.getByRole("button", { name: "Highlight", exact: true }).click();
    const notes = await openReaderPanel(app, "Notes");
    await expect(notes.getByRole("button", { name: /^“Kent Beck”/ })).toBeVisible();
    await closeReaderPanel(app, "Notes");
  });

  test("a press on the highlight opens its menu, and a drag over it selects its words", async () => {
    const byline = bookPage(app).getByText("by Kent Beck and Martin Fowler");
    const mark = app.getByRole("toolbar", { name: "Actions for the mark" });
    const selection = app.getByRole("toolbar", { name: "Actions for the selection" });
    await clickWords(byline, "Kent Beck");
    await expect(mark).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(mark).toHaveCount(0);
    await byline.selectText({ text: "Beck" });
    await expect(selection).toBeVisible();
    await expect(mark).toHaveCount(0);
    await app.keyboard.press("Escape");
    await expect(selection).toHaveCount(0);
  });

  test("makes the text larger from the appearance settings", async () => {
    const paragraph = bookPage(app).getByText(/^“If it stinks, change it\.”/);
    const fontSize = () => paragraph.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
    const before = await fontSize();
    await showReaderControls(app);
    await app.getByRole("button", { name: "Reading appearance" }).click();
    const sizes = app.getByRole("group", { name: "Font Size" });
    await expect(sizes.getByText("Medium", { exact: true })).toBeVisible();
    await sizes.getByRole("button", { name: "Larger text" }).click();
    await expect(sizes.getByText("Large", { exact: true })).toBeVisible();
    await sizes.getByRole("button", { name: "Larger text" }).click();
    await expect(sizes.getByText("XL", { exact: true })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(sizes).toHaveCount(0);
    await expect(async () => assert(await fontSize()).toBeGreaterThan(before)).toPass();
  });

  test("lists the highlight on the Notes page", async () => {
    await backToShelf(app);
    await goTo(app, "Notes");
    await expect(
      app.getByRole("button", { name: /^Refactoring: Improving the Design of Existing Code\s*,\s*1$/ }),
    ).toBeVisible();
    await expect(
      app.getByRole("region", { name: "All books" }).getByRole("button", { name: /^“Kent Beck”/ }),
    ).toBeVisible();
  });

  test("exports the listed notes as Markdown, under their chapter", async () => {
    const folder = mkdtempSync(join(tmpdir(), "readaware-e2e-notes-"));
    try {
      const target = join(folder, "notes.md");
      await app.standIns.queue("dialog.save", target);
      await app.getByRole("button", { name: "Export notes", exact: true }).click();
      await expect(app.getByRole("status").filter({ hasText: "Notes exported" })).toBeVisible();
      const { request } = await app.standIns.waitForRequest("dialog.save");
      assert(request).toMatchObject({ defaultPath: "ReadAware notes.md" });
      // The chapter comes from the book itself, which the page has not opened.
      assert(readFileSync(target, "utf8")).toMatch(
        /^# Refactoring: Improving the Design of Existing Code\n\nMartin Fowler\n\n## .*Bad Smells in Code\n\n> Kent Beck\n$/,
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    await goTo(app, "Library");
  });

  test("keeps the place, highlight and bookmark across a restart", async () => {
    app = await app.restart();
    await app.getByRole("button", { name: `Info about ${BOOKS.refactoring.title}`, exact: true }).click();
    const details = app.getByRole("dialog", { name: "Book details" });
    // Reading to chapter 3 gave the book a progress percentage, and the restart kept it.
    await expect(details.getByText(/^(?:[1-9]\d?)%$/)).toBeVisible();
    await details.getByRole("button", { name: "Close" }).click();

    await openBook(app, BOOKS.refactoring.title);
    await expect(chapterHeading()).toBeInViewport({ timeout: 20_000 });
    const notes = await openReaderPanel(app, "Notes");
    await expect(notes.getByRole("button", { name: /^“Kent Beck”/ })).toBeVisible();
    await expect(notes.getByRole("button", { name: /^Actions for “/ })).toHaveCount(1);
  });
});
