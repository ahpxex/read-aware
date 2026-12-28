import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { type App, expect, type LaunchedApp } from "@ahpx/understudy";
import { appearanceChoice, chooseAppearance, closeAppearance, openAppearance, setBookOnly } from "./appearance";
import { expectSoftPageEdges, expectTextToTheEdges } from "./page-edges";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  backToShelf,
  bookPage,
  closeReaderPanel,
  goToChapter3,
  leaveReader,
  openBook,
  openReaderPanel,
  openSettings,
  readerPosition,
  showReaderControls,
} from "./ui";

/** The top bar's position slider; its value text reads "page / pages · percent". */
function positionSlider(app: App) {
  return app.getByRole("slider", { name: "Reading position" });
}

/**
 * Scrolls down over the empty space below the visible section, outside the
 * book's own frame. The driver has no wheel, so this dispatches the events a
 * scroll there produces, at the element under that point. Returns false, doing
 * nothing, when the section reaches the bottom of the window.
 */
function wheelBelowSection(app: App): Promise<boolean> {
  return app
    .locator("iframe")
    .first()
    .evaluate((frame) => {
      const rect = frame.getBoundingClientRect();
      const y = rect.bottom + 40;
      if (y > window.innerHeight - 80) return false;
      const x = rect.left + rect.width / 2;
      const target = frame.ownerDocument.elementFromPoint(x, y);
      if (!target || target === frame) return false;
      for (let step = 0; step < 4; step++) {
        const init = { deltaY: 120, clientX: x, clientY: y, bubbles: true, composed: true, cancelable: true };
        target.dispatchEvent(new WheelEvent("wheel", init));
      }
      return true;
    });
}

/** Where the highest line of text on the page starts, in the app window's own coordinates. */
function firstLineTop(app: App): Promise<number> {
  return bookPage(app)
    .locator("body")
    .evaluate((body) => {
      const document = body.ownerDocument;
      const frame = document.defaultView!.frameElement!.getBoundingClientRect();
      const width = document.defaultView!.parent.innerWidth;
      const text = document.createRange();
      text.selectNodeContents(body);
      // Every column of the chapter is laid out in the frame; the page is the part in the window.
      const tops = Array.from(text.getClientRects())
        .filter((line) => line.height > 0 && line.left + frame.left >= 0 && line.right + frame.left <= width)
        .map((line) => line.top + frame.top);
      return Math.min(...tops);
    });
}

describe("the reader's tools", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({
      library: [BOOKS.refactoring.file, BOOKS.karamazov.file],
      // Asked before a model is connected.
      errors: [/AI is not configured/],
    });
  });
  afterAll(() => app?.close());

  test("writes a note on a highlighted passage", async () => {
    // The second page, reached by turning: a jump through the contents can
    // reflow the chapter a moment later, which drops a selection.
    await openBook(app, BOOKS.refactoring.title);
    await app.keyboard.press("ArrowRight");
    await expect(bookPage(app).getByRole("heading", { name: "About This E-Book" })).toBeInViewport();
    await bookPage(app)
      .getByText(/^EPUB is an open, industry-standard format/)
      .selectText({ text: "industry-standard" });
    await app.getByRole("button", { name: "Add a note" }).click();
    const editor = app.getByRole("group", { name: "Notes on this passage" });
    const note = editor.getByRole("textbox", { name: "Your note" });
    await note.fill("A standard, unevenly supported.");
    await note.press("ControlOrMeta+Enter");
    await expect(editor).toHaveCount(0);

    const notes = await openReaderPanel(app, "Notes");
    await expect(
      notes.getByRole("button", { name: /^“industry-standard” A standard, unevenly supported\. / }),
    ).toBeVisible();
    await closeReaderPanel(app, "Notes");
  });

  test("a double-click on the page, which selects a word, does not show the controls", async () => {
    const back = app.getByRole("button", { name: "Back to shelf" });
    await showReaderControls(app);
    await app.keyboard.press(" ");
    await expect(back).toBeHidden();
    // A single click shows the controls after a moment; the second click of a
    // double-click cancels that. (The driver's clicks are synthetic, so no
    // word is actually selected; the cancelled toggle is what this pins.)
    await bookPage(app)
      .getByText(/^EPUB is an open, industry-standard format/)
      .dblclick();
    await Bun.sleep(500);
    await expect(back).toBeHidden();
  });

  test("jumps to the end and back with the position slider", async () => {
    await showReaderControls(app);
    const slider = positionSlider(app);
    await slider.press("End");
    await expect(slider).toHaveAttribute("aria-valuetext", /^\d+ \/ \d+ · 100%$/);
    // A page turn hides the controls; a jump the reader makes with the slider keeps them.
    await Bun.sleep(500);
    await expect(slider).toBeVisible();
    const { page, pages } = await readerPosition(app);
    assert(pages - page).toBeLessThanOrEqual(1);
    await slider.press("Home");
    await expect(slider).toHaveAttribute("aria-valuetext", /^1 \/ \d+ · 0%$/);
    await Bun.sleep(500);
    await expect(slider).toBeVisible();
  });

  test("turning past the last page shows the completion screen, with the book finished and the choice to say otherwise", async () => {
    await showReaderControls(app);
    await positionSlider(app).press("End");
    await expect(positionSlider(app)).toHaveAttribute("aria-valuetext", /· 100%$/);
    // The jump offers the way back; staying takes the keyboard back to the page.
    await app
      .getByRole("group", { name: "Return to where you were" })
      .getByRole("button", { name: "Stay here" })
      .click();
    const completion = app.getByRole("heading", { name: BOOKS.refactoring.title, level: 1 });
    await expect(async () => {
      await app.keyboard.press("ArrowRight");
      await expect(completion).toBeVisible({ timeout: 1_500 });
    }).toPass();
    // Read to its end, the book is finished, as the store and the shelf have
    // it: the screen says so and offers to take it back.
    const finishedToggle = app.getByRole("button", { name: "Finished", exact: true });
    await expect(finishedToggle).toBeVisible();

    // Asking for a look back opens the chat over the completion screen, which
    // stays. Wait out the screen's exit fade, which would otherwise still show
    // it for a moment after a dismissal.
    await app.getByRole("button", { name: "Look back on this book" }).click();
    const chat = app.getByRole("region", { name: "Chat" });
    await expect(chat).toBeVisible();
    await Bun.sleep(1000);
    await expect(completion).toBeVisible();
    await chat.getByRole("button", { name: "Close chat" }).click();
    await expect(completion).toBeVisible();

    // Taking it back, then saying it again, each lands.
    await finishedToggle.click();
    const finish = app.getByRole("button", { name: "Mark as finished" });
    await expect(finish).toBeVisible();
    await finish.click();
    await expect(finishedToggle).toBeVisible();
    await app.getByRole("button", { name: "Back to the book" }).click();
    await expect(completion).toHaveCount(0);

    // What the reader marked is quoted there, and leads back to its page.
    await expect(async () => {
      await app.keyboard.press("ArrowRight");
      await expect(completion).toBeVisible({ timeout: 1_500 });
    }).toPass();
    await app.getByRole("button", { name: "industry-standard A standard, unevenly supported." }).click();
    await expect(completion).toHaveCount(0);
    await expect(bookPage(app).getByRole("heading", { name: "About This E-Book" })).toBeInViewport();
    await backToShelf(app);

    // Grouped by reading status, the shelf files the book under Finished. (A
    // list row names the status only for a book without progress.)
    const groupBy = async (option: "Reading status" | "None") => {
      await app.getByRole("button", { name: "Shelf view" }).click();
      const button = app.getByRole("group", { name: "Group by" }).getByRole("button", { name: option, exact: true });
      await button.click();
      await expect(button).toHaveAttribute("aria-pressed", "true");
      await app.keyboard.press("Escape");
    };
    await groupBy("Reading status");
    const finished = app.locator("section").filter({ has: app.getByText("Finished", { exact: true }) });
    await expect(finished.getByRole("button", { name: `${BOOKS.refactoring.title} cover` })).toBeVisible();
    await groupBy("None");
  });

  test("the controls cover no line of a two-page spread", async () => {
    await leaveReader(app);
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    // A page in the middle of the chapter: text runs from its very top.
    const chapterLeft = () =>
      app
        .locator("iframe")
        .first()
        .evaluate((frame) => frame.getBoundingClientRect().left);
    for (let turn = 0; turn < 2; turn++) {
      const before = await chapterLeft();
      await app.keyboard.press("ArrowRight");
      await expect(async () => assert(await chapterLeft()).toBeLessThan(before)).toPass();
    }
    // A turn puts the controls away as it lands, a moment after the page has moved.
    await Bun.sleep(1000);
    const back = app.getByRole("button", { name: "Back to shelf" });
    await expect(back).toBeHidden();
    await showReaderControls(app);
    const barBottom = await back.evaluate((button) => button.getBoundingClientRect().bottom);
    await expect(async () => assert(await firstLineTop(app)).toBeGreaterThanOrEqual(barBottom)).toPass();
  });

  test("opens an illustration in the image viewer and zooms it", async () => {
    await leaveReader(app);
    await openBook(app, BOOKS.karamazov.title);
    const viewer = app.getByRole("dialog", { name: "cover" });
    await expect(async () => {
      // A book that is only just opening does not take the click yet.
      if (!(await viewer.isVisible())) await bookPage(app).locator("img").first().click();
      await expect(viewer).toBeVisible({ timeout: 2_000 });
    }).toPass();
    const image = viewer.getByRole("img", { name: "cover" });
    const scale = () => image.evaluate((element) => (element as HTMLElement).style.transform);
    await expect(async () => assert(await scale()).toContain("scale(1)")).toPass();
    await viewer.getByRole("button", { name: "Zoom in" }).click();
    await expect(async () => assert(await scale()).toContain("scale(1.5)")).toPass();
    await viewer.getByRole("button", { name: "Zoom out" }).click();
    await expect(async () => assert(await scale()).toContain("scale(1)")).toPass();
    await app.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
  });

  test("reads one book in scroll mode, the others stay paginated", async () => {
    // The reader engine's layout, which the appearance setting drives.
    const engine = app.locator("foliate-paginator");
    await expect(engine).not.toHaveAttribute("flow", "scrolled");
    await openAppearance(app, "Advanced typography");
    await setBookOnly(app, true);
    await openAppearance(app, "Page");
    await appearanceChoice(app, "Reading Mode", "Scroll").click();
    // Escape at once, while the book re-opens in the new layout, still closes
    // the popover, and without an error.
    await closeAppearance(app);
    await expect(app.getByText("Something went wrong", { exact: false })).toHaveCount(0);
    await expect(engine).toHaveAttribute("flow", "scrolled");

    // A short section ends well above the window's bottom. A scroll over the
    // empty space below it lands outside the book's frame, and still has to
    // carry the reader on to the next section.
    const sectionText = () => bookPage(app).locator("body").innerText();
    let before = "";
    let wheeled = false;
    for (let page = 0; page < 6 && !wheeled; page++) {
      // A section crossing still in flight swallows a push (it would be the
      // same gesture's leftover momentum), so let the last one settle first.
      await Bun.sleep(1000);
      before = await sectionText();
      wheeled = await wheelBelowSection(app);
      if (!wheeled) await app.keyboard.press("PageDown");
    }
    assert(wheeled).toBe(true);
    await expect(async () => assert(await sectionText()).not.toBe(before)).toPass();

    await expect(async () => {
      await app.keyboard.press("ArrowDown");
      assert((await readerPosition(app)).page).toBeGreaterThan(1);
    }).toPass();

    await leaveReader(app);
    await openBook(app, BOOKS.refactoring.title);
    await expect(engine).not.toHaveAttribute("flow", "scrolled");
    await openAppearance(app, "Page");
    await expect(appearanceChoice(app, "Reading Mode", "Two Pages")).toHaveAttribute("aria-pressed", "true");
    await closeAppearance(app);
  });

  test("a scrolled book has no header and footer until asked for, then fades out at them, and no line stays faded", async () => {
    const settings = await openSettings(app, "Customize");
    await settings.getByRole("switch", { name: "Show header and footer" }).click();
    await app.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(app.getByLabel("Header", { exact: true })).toHaveCount(1);
    await openAppearance(app, "Page");
    const strips = app.getByRole("switch", { name: "Header and footer in scroll mode" });
    await expect(strips).toHaveCount(0);
    await chooseAppearance(app, "Reading Mode", "Scroll");
    await expect(strips).toHaveAttribute("aria-checked", "false");
    await closeAppearance(app);
    await expect(app.locator("foliate-paginator")).toHaveAttribute("flow", "scrolled");
    await expectTextToTheEdges(app);

    await openAppearance(app, "Page");
    await strips.click();
    await expect(strips).toHaveAttribute("aria-checked", "true");
    await closeAppearance(app);
    await expectSoftPageEdges(app);
  });
});
