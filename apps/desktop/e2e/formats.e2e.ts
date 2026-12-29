import { afterAll, beforeAll, beforeEach, describe, expect as assert } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { chooseAppearance, setBookOnly } from "./appearance";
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
    coverOf(app, FORMAT_BOOKS[format].title).filter({ has: app.getByText(format.toUpperCase(), { exact: true }) });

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

  test("shows a PDF's pages on a dark page color in scroll mode", async () => {
    await openBook(app, FORMAT_BOOKS.pdf.title);
    await showReaderControls(app);
    await app.getByRole("button", { name: "Reading appearance" }).click();
    await setBookOnly(app, true);
    await chooseAppearance(app, "Page Color", "Dark");
    await chooseAppearance(app, "Reading Mode", "Scroll");
    await app.keyboard.press("Escape");
    // A PDF is laid out by the fixed-layout engine, which the setting drives too.
    await expect(app.locator("foliate-fxl")).toHaveAttribute("flow", "scrolled");

    // The second page, with text and a black square on white paper. Each page
    // of a scrolled PDF is its own frame.
    const frames = app.locator("iframe");
    let page: Locator | undefined;
    await expect(async () => {
      page = undefined;
      for (let index = 0; index < (await frames.count()) && !page; index++) {
        const frame = frames.nth(index).frame();
        if ((await frame.getByText("Hello PDF world").count()) > 0) page = frame;
      }
      if (!page) await app.keyboard.press("PageDown");
      assert(page).toBeDefined();
    }).toPass();

    // The page is drawn again in the palette's colors: its paper becomes the
    // dark background, and its ink stays readable on it. Scroll mode draws a
    // page thousands of pixels across, where WebKit's filters return nothing,
    // and the page vanished into the background.
    await expect(async () => {
      const colors = await (page as Locator)
        .locator("canvas")
        .first()
        .evaluate((element) => {
          const canvas = element as HTMLCanvasElement;
          const background = getComputedStyle(canvas.ownerDocument.documentElement).backgroundColor;
          const [r = 0, g = 0, b = 0] = background.match(/\d+/g)?.map(Number) ?? [];
          // The page shows a finished bitmap, which only a canvas it is drawn on gives back.
          const copy = document.createElement("canvas");
          copy.width = canvas.width;
          copy.height = canvas.height;
          const context = copy.getContext("2d");
          if (!context || !canvas.width) return null;
          context.drawImage(canvas, 0, 0);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let paper = 0;
          let ink = 0;
          for (let index = 0; index < pixels.length; index += 4 * 7) {
            const distance =
              Math.abs((pixels[index] ?? 0) - r) +
              Math.abs((pixels[index + 1] ?? 0) - g) +
              Math.abs((pixels[index + 2] ?? 0) - b);
            if (distance <= 6) paper++;
            else if (distance >= 240) ink++;
          }
          return { background: [r, g, b], paper, ink };
        });
      assert(colors).not.toBeNull();
      // A dark background covering most of the page, with ink on it.
      assert(Math.max(...(colors?.background ?? [255]))).toBeLessThan(80);
      assert(colors?.paper ?? 0).toBeGreaterThan(colors?.ink ?? 0);
      assert(colors?.ink ?? 0).toBeGreaterThan(0);
    }).toPass();
    await backToShelf(app);
  });

  /** The PDF's page with text, one page at a time. */
  const openHelloPage = async () => {
    await showReaderControls(app);
    await app.getByRole("button", { name: "Reading appearance" }).click();
    await chooseAppearance(app, "Reading Mode", "Single Page");
    await app.keyboard.press("Escape");
    const contents = await openReaderPanel(app, "Table of contents");
    await contents.getByRole("button", { name: "Chapter One", exact: true }).click();
    await expect(contents).not.toBeInViewport();
    await expect(bookPage(app).getByText("Hello PDF world")).toBeInViewport();
  };

  /** The canvas of the page being shown: the pages before and after it are kept ready, hidden, in frames of their own. */
  const shownCanvas = async (): Promise<Locator> => {
    const canvases = bookPage(app).locator("canvas");
    for (let index = 0; index < (await canvases.count()); index++) {
      const canvas = canvases.nth(index);
      const shown = await canvas.evaluate(
        (element) => getComputedStyle(element.ownerDocument.defaultView!.frameElement!).visibility !== "hidden",
      );
      if (shown) return canvas;
    }
    throw new Error("No page of the PDF is shown");
  };

  test("a PDF page is zoomed, holds its zoom while locked, and is fitted to the width or whole", async () => {
    await openBook(app, FORMAT_BOOKS.pdf.title);
    // Come to from the page before, which stays ready beside it.
    await showReaderControls(app);
    await app.keyboard.press("ArrowLeft");
    await expect(position()).toHaveText(/^1 \/ 6 /);
    await openHelloPage();
    const zoom = app.getByRole("status").filter({ hasText: /^Zoom/ });
    /** How wide the page is drawn, in pixels of the window. */
    const width = async () => (await shownCanvas()).evaluate((canvas) => canvas.getBoundingClientRect().width);
    const fitted = await width();

    await showReaderControls(app);
    await app.keyboard.press("ControlOrMeta+=");
    await expect(zoom).toContainText(/1[1-9]\d%/);
    await expect(async () => assert(await width()).toBeGreaterThan(fitted)).toPass();
    const zoomed = await width();

    // Locked, the view holds through a turn of the page.
    await zoom.getByRole("button", { name: "Lock the zoomed view" }).click();
    await app.keyboard.press("PageDown");
    await expect(async () => assert(await width()).toBeCloseTo(zoomed, 0)).toPass();
    await zoom.getByRole("button", { name: "Unlock the view" }).click();
    await zoom.getByRole("button", { name: "Reset zoom to fit" }).click();
    await expect(async () => assert(await width()).toBeCloseTo(fitted, 0)).toPass();
    await expect(zoom.getByRole("button")).toHaveCount(0);

    // The whole page is as high as the window, the page's width as wide.
    const { width: window } = await app.viewport();
    await showReaderControls(app);
    await app.getByRole("button", { name: "Reading appearance" }).click();
    await chooseAppearance(app, "Reading Mode", "Scroll");
    await chooseAppearance(app, "Fit", "Whole page");
    await expect(async () => assert(await width()).toBeLessThan(window * 0.75)).toPass();
    await chooseAppearance(app, "Fit", "Page width");
    await expect(async () => assert(await width()).toBeGreaterThan(window * 0.9)).toPass();
    await chooseAppearance(app, "Fit", "Whole page");
    await app.keyboard.press("Escape");
    await backToShelf(app);
  });

  test("the rendering of a PDF on a dark page color keeps the book's own colors when asked", async () => {
    await openBook(app, FORMAT_BOOKS.pdf.title);
    await openHelloPage();
    /** The brightness of the drawn page's corner: its paper. */
    const paper = async () =>
      (await shownCanvas()).evaluate((element) => {
        const source = element as HTMLCanvasElement;
        const copy = document.createElement("canvas");
        copy.width = copy.height = 8;
        const context = copy.getContext("2d")!;
        context.drawImage(source, 0, 0, 8, 8, 0, 0, 8, 8);
        return context.getImageData(4, 4, 1, 1).data[0]!;
      });
    await showReaderControls(app);
    await app.getByRole("button", { name: "Reading appearance" }).click();
    await chooseAppearance(app, "Page Color", "Dark");
    await chooseAppearance(app, "Page Rendering", "Follow page color");
    await expect(async () => assert(await paper()).toBeLessThan(80)).toPass();
    await chooseAppearance(app, "Page Rendering", "Original");
    await expect(async () => assert(await paper()).toBeGreaterThan(240)).toPass();
    await app.keyboard.press("Escape");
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
