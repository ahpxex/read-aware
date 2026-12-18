import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { type App, expect, type LaunchedApp } from "understudy";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  backToShelf,
  bookPage,
  closeReaderPanel,
  leaveReader,
  openBook,
  openReaderPanel,
  readerPosition,
  showReaderControls,
} from "./ui";

/** The top bar's position slider; its value text reads "page / pages · percent". */
function positionSlider(app: App) {
  return app.getByRole("slider", { name: "Reading position" });
}

/** Opens the reading appearance popover from the top bar. */
async function openAppearance(app: App) {
  await showReaderControls(app);
  await app.getByRole("button", { name: "Reading appearance" }).click();
  const mode = app.getByRole("group", { name: "Reading Mode" });
  await expect(mode).toBeVisible();
  return mode;
}

describe("the reader's tools", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.karamazov.file] });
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

  test("jumps to the end and back with the position slider", async () => {
    await showReaderControls(app);
    const slider = positionSlider(app);
    await slider.press("End");
    await expect(slider).toHaveAttribute("aria-valuetext", /^\d+ \/ \d+ · 100%$/);
    const { page, pages } = await readerPosition(app);
    assert(pages - page).toBeLessThanOrEqual(1);
    await slider.press("Home");
    await expect(slider).toHaveAttribute("aria-valuetext", /^1 \/ \d+ · 0%$/);
  });

  test("turning past the last page shows the completion screen, which marks the book finished", async () => {
    await showReaderControls(app);
    await positionSlider(app).press("End");
    await expect(positionSlider(app)).toHaveAttribute("aria-valuetext", /· 100%$/);
    // The jump offers the way back; staying takes the keyboard back to the page.
    await app
      .getByRole("group", { name: "Return to where you were" })
      .getByRole("button", { name: "Stay here" })
      .click();
    const finish = app.getByRole("button", { name: "Mark as finished" });
    await expect(async () => {
      await app.keyboard.press("ArrowRight");
      await expect(finish).toBeVisible({ timeout: 1_500 });
    }).toPass();
    const completion = app.getByRole("heading", { name: BOOKS.refactoring.title, level: 1 });
    await expect(completion).toBeVisible();

    await finish.click();
    await expect(app.getByRole("button", { name: "Finished", exact: true })).toBeVisible();
    await app.getByRole("button", { name: "Back to the book" }).click();
    await expect(completion).toHaveCount(0);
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

  test("opens an illustration in the image viewer and zooms it", async () => {
    await leaveReader(app);
    await openBook(app, BOOKS.karamazov.title);
    await bookPage(app).locator("img").first().click();
    const viewer = app.getByRole("dialog", { name: "cover" });
    await expect(viewer).toBeVisible();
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
    let mode = await openAppearance(app);
    await app.getByRole("group", { name: "Apply to" }).getByRole("button", { name: "This book" }).click();
    await mode.getByRole("button", { name: "Scroll" }).click();
    await expect(mode.getByRole("button", { name: "Scroll" })).toHaveAttribute("aria-pressed", "true");
    await expect(engine).toHaveAttribute("flow", "scrolled");
    // Escape closes the popover once the book has reflowed (see known issues).
    await expect(async () => {
      await app.keyboard.press("Escape");
      await expect(mode).toHaveCount(0, { timeout: 1_000 });
    }).toPass();

    await expect(async () => {
      await app.keyboard.press("ArrowDown");
      assert((await readerPosition(app)).page).toBeGreaterThan(1);
    }).toPass();

    await leaveReader(app);
    await openBook(app, BOOKS.refactoring.title);
    await expect(engine).not.toHaveAttribute("flow", "scrolled");
    mode = await openAppearance(app);
    await expect(mode.getByRole("button", { name: "Two Pages" })).toHaveAttribute("aria-pressed", "true");
    await app.keyboard.press("Escape");
    await expect(mode).toHaveCount(0);
  });
});
