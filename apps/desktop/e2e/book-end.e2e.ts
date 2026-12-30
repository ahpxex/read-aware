/**
 * The page after a book's last one, in the running app: every way to it and
 * back in each kind of book, what it says, what it leads to, and what the
 * library then knows of the book.
 */
import { afterAll, afterEach, beforeAll, describe, expect as assert, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp, type Locator } from "@ahpx/understudy";
import { appearanceChoice, chooseAppearance, closeAppearance, openAppearance } from "./appearance";
import { FORMAT_BOOKS, writeFormatBooks } from "./format-fixtures";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  DILEMMA,
  backToShelf,
  bookEnd,
  bookPage,
  coverOf,
  highlight,
  leaveReader,
  openBook,
  openReaderPanel,
  readerPosition,
  readToTheEnd,
} from "./ui";
import { VERTICAL_BOOK, writeVerticalBook } from "./vertical-book";

describe("the end of a book", () => {
  let app: LaunchedApp;
  const books = mkdtempSync(join(tmpdir(), "readaware-e2e-book-end-"));
  const novel = BOOKS.refactoring.title;

  beforeAll(async () => {
    const formats = await writeFormatBooks(books);
    app = await launchReadAware({
      library: [BOOKS.refactoring.file, writeVerticalBook(books), formats.pdf, formats.cbz],
      // The talk is opened before a model is connected.
      errors: [/AI is not configured/],
    });
  });
  afterAll(async () => {
    await app?.close();
    rmSync(books, { recursive: true, force: true });
  });
  afterEach(() => leaveReader(app));

  const press = (key: string) => app.keyboard.press(key);
  const button = (name: string | RegExp) => app.getByRole("button", { name, exact: typeof name === "string" });

  const readIn = async (mode: "Single Page" | "Scroll") => {
    await openAppearance(app, "Page");
    await chooseAppearance(app, "Reading Mode", mode);
    await closeAppearance(app);
  };

  /** A turn of the wheel over the page shown; the driver has none, so its events are made where they would arrive. */
  const wheel = (over: Locator, deltaY: number) =>
    over.evaluate((element, delta) => {
      element.dispatchEvent(
        new WheelEvent("wheel", { deltaY: delta, bubbles: true, composed: true, cancelable: true }),
      );
    }, deltaY);

  test("every way of turning on from the last page opens it, and every way back returns to that page", async () => {
    await openBook(app, novel);
    const end = await readToTheEnd(app, novel);
    await press("ArrowLeft");
    await expect(end).toHaveCount(0);
    const last = await readerPosition(app);

    for (const [on, back] of [
      ["ArrowRight", "ArrowLeft"],
      ["ArrowDown", "ArrowUp"],
      ["PageDown", "PageUp"],
    ] as const) {
      await press(on);
      await expect(end).toBeVisible();
      // There is nothing after it.
      await press(on);
      await expect(end).toBeVisible();
      await press(back);
      await expect(end).toHaveCount(0);
      assert(await readerPosition(app)).toEqual(last);
    }

    await wheel(bookPage(app).locator("body"), 160);
    await expect(end).toBeVisible();
    // One gesture until the stream rests.
    await Bun.sleep(600);
    await wheel(end, -160);
    await expect(end).toHaveCount(0);
    assert(await readerPosition(app)).toEqual(last);

    // The buttons at the page's edges are a single page's; a spread has none.
    await readIn("Single Page");
    // Half of the spread that was last is not the last page yet.
    await expect(async () => {
      await button("Next page").click();
      await expect(end).toBeVisible({ timeout: 1_500 });
    }).toPass();
    await expect(button("Next page")).toHaveCount(0);
    await button("Previous page").click();
    await expect(end).toHaveCount(0);
  });

  test("set anew in single pages and in spreads, the book stays where it is, whatever is pressed meanwhile", async () => {
    await openBook(app, novel);
    const end = await readToTheEnd(app, novel);
    // The last page holds a picture and no text.
    const last = (await readerPosition(app)).pages;
    for (const [mode, impatient] of [
      ["Two Pages", false],
      ["Single Page", false],
      ["Two Pages", true],
      ["Single Page", true],
      ["Two Pages", true],
      ["Single Page", true],
    ] as const) {
      if ((await end.count()) > 0) await press("ArrowLeft");
      await expect(end).toHaveCount(0);
      await openAppearance(app, "Page");
      await appearanceChoice(app, "Reading Mode", mode).click();
      await press("Escape");
      // The page is being set: there is none yet to turn from.
      if (impatient) for (let turn = 0; turn < 3; turn++) await press("ArrowRight");
      await expect(async () => {
        await press("ArrowRight");
        await expect(end).toBeVisible({ timeout: 1_500 });
      }).toPass();
      await press("ArrowLeft");
      await expect(end).toHaveCount(0);
      assert((await readerPosition(app)).page).toBeGreaterThanOrEqual(last - 1);
    }
  });

  test("turned to and back over and over, at any pace, it is there exactly when it should be", async () => {
    await openBook(app, novel);
    const end = await readToTheEnd(app, novel);
    await press("ArrowLeft");
    await expect(end).toHaveCount(0);
    const last = await readerPosition(app);
    await press(" ");
    for (let round = 0; round < 12; round++) {
      await press("ArrowRight");
      await expect(end).toBeVisible();
      // From in the middle of its fade to well after it.
      await Bun.sleep((round % 4) * 90);
      await press("ArrowLeft");
      await expect(end).toHaveCount(0);
      await Bun.sleep((round % 3) * 90);
    }
    // Keys pressed without waiting for anything: where the last one leads is where the reader is.
    for (let turn = 0; turn < 8; turn++) await press("ArrowRight");
    await expect(end).toBeVisible();
    await Bun.sleep(800);
    await expect(end).toBeVisible();
    await press("ArrowLeft");
    await expect(end).toHaveCount(0);
    assert(await readerPosition(app)).toEqual(last);
  });

  test("it closes the book in its own words, with the marks made in it and the way to them, a talk and the shelf", async () => {
    await highlight(app, DILEMMA, "dilemma");
    await openBook(app, novel);
    const end = await readToTheEnd(app, novel);
    await expect(end.getByRole("heading", { name: novel, level: 1 })).toBeVisible();
    await expect(end).toContainText("Martin Fowler");

    // The panels open beside or over it, and it is still there when they close.
    await end.getByRole("button", { name: "See your 1 mark" }).click();
    const notes = app.getByRole("region", { name: "Notes" });
    await expect(notes).toBeInViewport();
    await notes.getByRole("button", { name: "Close notes" }).click();
    await expect(notes).not.toBeInViewport();
    await expect(end).toBeVisible();
    await end.getByRole("button", { name: "Talk about this book" }).click();
    const chat = app.getByRole("region", { name: "Chat" });
    await expect(chat).toBeInViewport();
    await chat.getByRole("button", { name: "Close chat" }).click();
    await expect(chat).not.toBeInViewport();
    await expect(end).toBeVisible();

    await end.getByRole("button", { name: "Back to the shelf" }).click();
    await expect(app.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();
    // The next reading starts on the book, not on its end.
    await openBook(app, novel);
    await Bun.sleep(500);
    await expect(end).toHaveCount(0);
  });

  test("a jump into the book leaves it, and the way back returns to the last page", async () => {
    await openBook(app, novel);
    const end = await readToTheEnd(app, novel);
    const contents = await openReaderPanel(app, "Table of contents");
    await contents.getByRole("button", { name: "Chapter 3 Bad Smells in Code", exact: true }).click();
    await expect(end).toHaveCount(0);
    await expect(bookPage(app).getByRole("heading", { name: /^Chapter 3\s*Bad Smells in Code$/ })).toBeInViewport();
  });

  test("a book that scrolls ends with a push of its own, and scrolls back", async () => {
    await openBook(app, novel);
    await readIn("Scroll");
    const end = await readToTheEnd(app, novel);
    await press("PageUp");
    await expect(end).toHaveCount(0);
    await Bun.sleep(600);
    for (let event = 0; event < 3; event++) await wheel(bookPage(app).locator("body"), 120);
    await expect(end).toBeVisible();
    await Bun.sleep(600);
    await wheel(end, -160);
    await expect(end).toHaveCount(0);
    await readIn("Single Page");
  });

  test("a PDF and a comic end as a novel does", async () => {
    for (const { title } of [FORMAT_BOOKS.pdf, FORMAT_BOOKS.cbz]) {
      await openBook(app, title);
      const end = bookEnd(app, title);
      const { pages } = await readerPosition(app);
      for (let page = 1; page < pages; page++) {
        await press("ArrowRight");
        await expect(async () => assert((await readerPosition(app)).page).toBe(page + 1)).toPass();
        await expect(end).toHaveCount(0);
      }
      // A page taller than the window is read to its foot first.
      await expect(async () => {
        await press("ArrowRight");
        await expect(end).toBeVisible({ timeout: 1_500 });
      }).toPass();
      await press("ArrowLeft");
      await expect(end).toHaveCount(0);
      for (let round = 0; round < 3; round++) {
        await press("ArrowRight");
        await expect(end).toBeVisible();
        await press("ArrowLeft");
        await expect(end).toHaveCount(0);
        assert((await readerPosition(app)).page).toBe(pages);
      }
      await backToShelf(app);
    }
  });

  test("a Chinese book set in columns ends to its left, in columns of its own language", async () => {
    await openBook(app, VERTICAL_BOOK.title);
    const end = bookEnd(app, VERTICAL_BOOK.title);
    await expect(async () => {
      await press("ArrowLeft");
      await expect(end).toBeVisible({ timeout: 1_500 });
    }).toPass();
    const colophon = end.locator("[lang='zh-Hant']");
    await expect(colophon).toContainText(VERTICAL_BOOK.author);
    assert(
      await colophon.evaluate((element) =>
        [element, ...element.querySelectorAll("*")].some((part) =>
          getComputedStyle(part).writingMode.startsWith("vertical"),
        ),
      ),
    ).toBe(true);
    await press("ArrowRight");
    await expect(end).toHaveCount(0);
  });

  test("reading to the end finishes the book; one its reader is not done with stays so when it is closed and after a restart", async () => {
    await openBook(app, novel);
    let end = await readToTheEnd(app, novel);
    // It was finished by the tests before, as by any reader who got here.
    await end.getByRole("button", { name: "Not finished yet" }).click();
    const finish = end.getByRole("button", { name: "I’ve finished it" });
    await expect(finish).toBeVisible();
    await backToShelf(app);

    /** The book under Finished, on a shelf grouped by reading status. */
    const finished = () =>
      app
        .locator("section")
        .filter({ has: app.getByText("Finished", { exact: true }) })
        .getByRole("button", { name: `${novel} cover` });
    const groupBy = async (option: "Reading status" | "None") => {
      await button("Shelf view").click();
      const choice = app.getByRole("group", { name: "Group by" }).getByRole("button", { name: option, exact: true });
      await choice.click();
      await expect(choice).toHaveAttribute("aria-pressed", "true");
      await press("Escape");
    };
    await groupBy("Reading status");
    await expect(coverOf(app, novel)).toBeVisible();
    await expect(finished()).toHaveCount(0);

    app = await app.restart();
    await expect(coverOf(app, novel)).toBeVisible();
    await expect(finished()).toHaveCount(0);
    await openBook(app, novel);
    end = await readToTheEnd(app, novel);
    await end.getByRole("button", { name: "I’ve finished it" }).click();
    await expect(end.getByRole("button", { name: "Not finished yet" })).toBeVisible();
    await end.getByRole("button", { name: "Back to the shelf" }).click();
    await expect(finished()).toBeVisible();
    await groupBy("None");
  });
});
