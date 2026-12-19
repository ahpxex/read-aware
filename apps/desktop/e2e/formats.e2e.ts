import { afterAll, beforeAll, beforeEach, describe, expect as assert, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { FORMAT_BOOKS, writeFormatBooks } from "./format-fixtures";
import { launchReadAware } from "./readaware";
import { backToShelf, bookPage, coverOf, leaveReader, openBook, openReaderPanel, showReaderControls } from "./ui";

describe("books in other formats", () => {
  let app: LaunchedApp;
  const books = mkdtempSync(join(tmpdir(), "readaware-e2e-formats-"));

  beforeAll(async () => {
    const files = await writeFormatBooks(books);
    app = await launchReadAware({ library: Object.values(files) });
  });
  afterAll(async () => {
    await app?.close();
    rmSync(books, { recursive: true, force: true });
  });
  // Each test starts on the shelf, even after one that failed inside a book.
  beforeEach(() => leaveReader(app));

  /** A MOBI or KF8 fixture's cover: they share a title, and the placeholder cover names the format. */
  const palmCover = (format: "mobi" | "azw3") =>
    coverOf(app, FORMAT_BOOKS[format].title).filter({ has: app.getByText(format, { exact: true }) });

  /** The top bar's position line, e.g. "2 / 3 · 67%". */
  const position = () => app.getByText(/^\d+ \/ \d+ · \d+%$/);

  /** Every loaded picture on the page has decoded. */
  const picturesLoaded = () =>
    expect(async () => {
      const pictures = bookPage(app).locator("img");
      const count = await pictures.count();
      assert(count).toBeGreaterThan(0);
      for (let index = 0; index < count; index++) {
        assert(await pictures.nth(index).evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(
          0,
        );
      }
    }).toPass();

  test("puts every format on the shelf", async () => {
    for (const book of [FORMAT_BOOKS.pdf, FORMAT_BOOKS.cbz, FORMAT_BOOKS.fb2, FORMAT_BOOKS.txt, FORMAT_BOOKS.md]) {
      await expect(coverOf(app, book.title)).toBeVisible();
    }
    await expect(coverOf(app, FORMAT_BOOKS.mobi.title)).toHaveCount(2);
    await expect(palmCover("mobi")).toHaveCount(1);
    await expect(palmCover("azw3")).toHaveCount(1);
  });

  test("turns the pages of a PDF and follows its outline and links", async () => {
    await openBook(app, FORMAT_BOOKS.pdf.title);
    await showReaderControls(app);
    await expect(position()).toHaveText(/^1 \/ 6 /);
    await app.keyboard.press("ArrowRight");
    await expect(bookPage(app).getByText("Hello PDF world")).toBeInViewport();
    await expect(position()).toHaveText(/^2 \/ 6 /);

    // The page's link annotation goes to the final chapter.
    await bookPage(app).getByRole("link", { name: "Go to final chapter" }).click();
    await expect(bookPage(app).getByText("Final chapter", { exact: true })).toBeInViewport();
    await expect(bookPage(app).getByText("Hello PDF world")).not.toBeInViewport();

    // The outline is the table of contents; choosing an entry closes it.
    const contents = await openReaderPanel(app, "Table of contents");
    await expect(contents.getByRole("button", { name: "Final Chapter", exact: true })).toBeVisible();
    await contents.getByRole("button", { name: "Chapter One", exact: true }).click();
    await expect(contents).not.toBeInViewport();
    await expect(bookPage(app).getByText("Hello PDF world")).toBeInViewport();
    await backToShelf(app);
  });

  test("pages through a comic", async () => {
    await openBook(app, FORMAT_BOOKS.cbz.title);
    await picturesLoaded();
    await showReaderControls(app);
    await expect(position()).toHaveText(/^1 \/ 3 /);
    await app.keyboard.press("ArrowRight");
    await expect(position()).toHaveText(/^2 \/ 3 /);
    await app.keyboard.press("ArrowRight");
    await expect(position()).toHaveText(/^3 \/ 3 /);
    await backToShelf(app);
  });

  test("reads a MOBI book and follows its table of contents", async () => {
    await openBook(app, palmCover("mobi"));
    await expect(bookPage(app).getByText("中文 opening.")).toBeInViewport();
    const contents = await openReaderPanel(app, "Table of contents");
    await contents.getByRole("button", { name: "Second Chapter", exact: true }).click();
    await expect(bookPage(app).getByRole("heading", { name: "Hello MOBI" })).toBeInViewport();
    await expect(bookPage(app).getByText("A real chapter.")).toBeInViewport();
    // The chapter's picture comes from the book's own image record.
    await picturesLoaded();
    await backToShelf(app);
  });

  test("reads a KF8 (AZW3) book with its picture", async () => {
    await openBook(app, palmCover("azw3"));
    await expect(bookPage(app).getByText("Hello KF8 中文")).toBeInViewport();
    await picturesLoaded();
    await backToShelf(app);
  });

  test("reads an FB2 book and shows its footnote", async () => {
    await openBook(app, FORMAT_BOOKS.fb2.title);
    await expect(bookPage(app).getByRole("heading", { name: "Chapter One" })).toBeInViewport();
    await expect(bookPage(app).getByRole("cell", { name: "Cell" })).toBeVisible();
    // Following a link in the book is not a tap on the page: the controls stay as they were.
    const back = app.getByRole("button", { name: "Back to shelf" });
    await expect(back).toBeHidden();
    await bookPage(app).getByRole("link", { name: "1", exact: true }).click();
    const note = app.getByRole("dialog", { name: "Note" });
    await expect(note).toContainText("Footnote text.");
    await Bun.sleep(500);
    await expect(back).toBeHidden();
    await note.getByRole("button", { name: "Close note" }).click();
    await expect(note).toHaveCount(0);
    await backToShelf(app);
  });

  test("reads plain text and Markdown", async () => {
    await openBook(app, FORMAT_BOOKS.txt.title);
    await expect(bookPage(app).getByText("The first paragraph of a plain text file.")).toBeInViewport();
    await expect(bookPage(app).getByText("The second paragraph ends the file.")).toBeInViewport();
    await backToShelf(app);

    await openBook(app, FORMAT_BOOKS.md.title);
    await expect(bookPage(app).getByRole("heading", { name: FORMAT_BOOKS.md.title })).toBeInViewport();
    // Markdown is rendered, not shown as source.
    await expect(bookPage(app).getByText("A paragraph with strong words.")).toBeVisible();
    await expect(bookPage(app).locator("strong")).toHaveText("strong");
    await backToShelf(app);
  });
});
