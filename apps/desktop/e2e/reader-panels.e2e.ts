/** The panels beside the open book and what they list: kept open beside the page, resized, searched, renamed; and the image viewer. */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { type App, expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { copiedTexts } from "./clipboard";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  bookPage,
  CHAPTER_1,
  CHAPTER_1_HEADING,
  CHAPTER_3_HEADING,
  clickWords,
  closeReaderPanel,
  DILEMMA,
  FIRST_EDITION,
  goToChapter3,
  leaveReader,
  openBook,
  openReaderPanel,
  selectPassage,
  showReaderControls,
} from "./ui";

const widthOf = (panel: Locator) => panel.evaluate((element) => element.getBoundingClientRect().width);

/** Drags a panel's edge, which listens to the pointer that pressed it. */
async function dragEdge(edge: Locator, by: number): Promise<void> {
  await edge.evaluate((element, by) => {
    // A pointer the page did not see cannot be captured: the capture is the element's own here.
    let captured = false;
    element.setPointerCapture = () => void (captured = true);
    element.hasPointerCapture = () => captured;
    element.releasePointerCapture = () => void (captured = false);
    const x = element.getBoundingClientRect().x;
    const send = (type: string, clientX: number) =>
      element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX }));
    send("pointerdown", x);
    send("pointermove", x + by / 2);
    send("pointermove", x + by);
    send("pointerup", x + by);
  }, by);
}

const heading = (app: App, name: RegExp) => bookPage(app).getByRole("heading", { name });

describe("the panels beside the page", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.karamazov.file] });
    await openBook(app, BOOKS.refactoring.title);
  });
  afterAll(() => app?.close());

  test("a pinned panel stays while the reader moves about, at the width it was given, in the next book too", async () => {
    let contents = await openReaderPanel(app, "Table of contents");
    await contents.getByRole("button", { name: "Pin beside the page" }).click();
    await contents.getByRole("button", { name: CHAPTER_1, exact: true }).click();
    await expect(heading(app, CHAPTER_1_HEADING)).toBeInViewport();
    // Unpinned, it would have made way for the chapter.
    await expect(contents).toBeInViewport();

    const before = await widthOf(contents);
    await dragEdge(contents.getByRole("separator", { name: "Resize contents panel" }), 60);
    await expect(async () => assert(await widthOf(contents)).toBeCloseTo(before + 60, 0)).toPass();

    app = await app.restart();
    await openBook(app, BOOKS.karamazov.title);
    contents = await openReaderPanel(app, "Table of contents");
    assert(await widthOf(contents)).toBeCloseTo(before + 60, 0);
    await contents.getByRole("button", { name: "Unpin from beside the page" }).click();
    await closeReaderPanel(app, "Table of contents");
    await leaveReader(app);
  });

  test("the chat and the top bar are pinned the same way", async () => {
    await openBook(app, BOOKS.refactoring.title);
    await showReaderControls(app);
    await app.getByRole("button", { name: "Chat", exact: true }).click();
    const chat = app.getByRole("region", { name: "Chat" });
    await expect(chat).toBeInViewport();
    const before = await widthOf(chat);
    // Its edge is the left one: pulled to the left, the panel grows.
    await dragEdge(chat.getByRole("separator", { name: "Resize chat panel" }), -50);
    await expect(async () => assert(await widthOf(chat)).toBeCloseTo(before + 50, 0)).toPass();
    await chat.getByRole("button", { name: "Pin beside the page" }).click();
    await goToChapter3(app);
    await expect(chat).toBeInViewport();
    await chat.getByRole("button", { name: "Unpin from beside the page" }).click();
    await chat.getByRole("button", { name: "Close chat" }).click();
    await expect(chat).not.toBeInViewport();

    await showReaderControls(app);
    await app.getByRole("button", { name: "Pin the top bar" }).click();
    await app.keyboard.press("ArrowRight");
    await Bun.sleep(1_000);
    const back = app.getByRole("button", { name: "Back to shelf" });
    await expect(back).toBeVisible();
    // From the chapter's first page: with the bar's room it has more lines, and still opens the chapter.
    await app.keyboard.press("ArrowLeft");
    await expect(heading(app, CHAPTER_3_HEADING)).toBeInViewport();
    await app.getByRole("button", { name: "Unpin the top bar" }).click();
    await expect(app.getByRole("button", { name: "Pin the top bar" })).toBeVisible();
    await expect(heading(app, CHAPTER_3_HEADING)).toBeInViewport();
    // Back over the chapter's beginning: a turn like any other, so the controls go.
    await app.keyboard.press("ArrowLeft");
    await expect(back).toBeHidden();
  });

  test("a chapter's sections fold away and unfold in the contents", async () => {
    const contents = await openReaderPanel(app, "Table of contents");
    const section = contents.getByRole("button", { name: "The Starting Point", exact: true });
    const toggle = (action: "Expand" | "Collapse") =>
      contents.getByRole("button", { name: `${action} ${CHAPTER_1}`, exact: true });
    if (await section.isVisible()) await toggle("Collapse").click();
    await toggle("Expand").click();
    await expect(section).toBeVisible();
    await toggle("Collapse").click();
    await expect(section).toHaveCount(0);
    await closeReaderPanel(app, "Table of contents");
  });

  test("copies the selected words, and those of a mark", async () => {
    await goToChapter3(app);
    await selectPassage(app, DILEMMA, "the dilemma");
    await app
      .getByRole("toolbar", { name: "Actions for the selection" })
      .getByRole("button", { name: "Copy selection" })
      .click();
    await expect(async () => assert(await copiedTexts(app)).toEqual(["the dilemma"])).toPass();

    await selectPassage(app, FIRST_EDITION, "the first edition");
    await app.getByRole("button", { name: "Highlight", exact: true }).click();
    const bar = app.getByRole("toolbar", { name: "Actions for the mark" });
    // The mark is drawn once it is kept; pressed before that, the words are only words.
    await expect(async () => {
      await clickWords(bookPage(app).getByText(FIRST_EDITION), "the first edition");
      await expect(bar).toBeVisible({ timeout: 1_500 });
    }).toPass();
    await bar.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(async () => assert((await copiedTexts(app)).at(-1)).toBe("the first edition")).toPass();
    await app.keyboard.press("Escape");
  });

  test("a bookmark is renamed, opened, found by its name and deleted", async () => {
    await showReaderControls(app);
    await app.getByRole("button", { name: "Bookmark this page" }).click();
    let notes = await openReaderPanel(app, "Notes");
    const actions = notes.getByRole("button", { name: /^Actions for “/ });
    const name = notes.getByRole("textbox", { name: "Bookmark name" });
    await actions.click();
    await app.getByRole("menuitem", { name: "Rename" }).click();
    await name.fill("Never mind");
    await name.press("Escape");
    await expect(name).toHaveCount(0);
    await expect(notes.getByText("Never mind")).toHaveCount(0);
    await actions.click();
    await app.getByRole("menuitem", { name: "Rename" }).click();
    await name.fill("Where the smells begin");
    await name.press("Enter");
    const bookmark = notes.getByRole("button", { name: /^Where the smells begin/ });
    await expect(bookmark).toBeVisible();

    const contents = await openReaderPanel(app, "Table of contents");
    await contents.getByRole("button", { name: CHAPTER_1, exact: true }).click();
    await expect(heading(app, CHAPTER_1_HEADING)).toBeInViewport();
    notes = await openReaderPanel(app, "Notes");
    await bookmark.click();
    await expect(heading(app, CHAPTER_3_HEADING)).toBeInViewport();

    // The book's search finds chapters, pages, bookmarks and marks beside the text.
    const search = async (text: string) => {
      await showReaderControls(app);
      const field = app.getByRole("searchbox", { name: "Search this book" });
      if ((await field.count()) === 0) await app.getByRole("button", { name: "Search this book" }).click();
      await field.fill(text);
    };
    await search("Refactoring: A First Example");
    await app.getByRole("button", { name: CHAPTER_1, exact: true }).last().click();
    await expect(heading(app, CHAPTER_1_HEADING)).toBeInViewport();
    await search("Where the smells begin");
    await app.getByRole("button", { name: "Where the smells begin", exact: true }).click();
    await expect(heading(app, CHAPTER_3_HEADING)).toBeInViewport();
    await search("the first edition");
    await app.getByRole("button", { name: "“the first edition”", exact: true }).click();
    await expect(bookPage(app).getByText(FIRST_EDITION)).toBeInViewport();
    await app.keyboard.press("Escape");

    notes = await openReaderPanel(app, "Notes");
    await actions.click();
    await app.getByRole("menuitem", { name: "Delete" }).click();
    await expect(bookmark).toHaveCount(0);
    await app.getByRole("button", { name: "Undo" }).click();
    await expect(bookmark).toBeVisible();
    await actions.click();
    await app.getByRole("menuitem", { name: "Delete" }).click();
    await expect(bookmark).toHaveCount(0);
    await closeReaderPanel(app, "Notes");
  });

  test("a mark is deleted where the book's notes are listed", async () => {
    const notes = await openReaderPanel(app, "Notes");
    const mark = notes.getByRole("button", { name: /^“the first edition”/ });
    await notes.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(mark).toHaveCount(0);
    await closeReaderPanel(app, "Notes");
  });

  test("the image viewer zooms by its keys, turns the picture and closes with its button", async () => {
    await leaveReader(app);
    await openBook(app, BOOKS.karamazov.title);
    // Past the end of a book just opened the page may be anywhere: its first page is the cover.
    await showReaderControls(app);
    await app.getByRole("slider", { name: "Reading position" }).press("Home");
    const viewer = app.getByRole("dialog", { name: "cover" });
    await expect(async () => {
      if (!(await viewer.isVisible())) await bookPage(app).locator("img").first().click();
      await expect(viewer).toBeVisible({ timeout: 2_000 });
    }).toPass();
    const transform = () =>
      viewer.getByRole("img", { name: "cover" }).evaluate((element) => (element as HTMLElement).style.transform);
    const shows = (part: string) => expect(async () => assert(await transform()).toContain(part)).toPass();
    await shows("scale(1)");
    await app.keyboard.press("+");
    await shows("scale(1.5)");
    await app.keyboard.press("-");
    await shows("scale(1)");
    await app.keyboard.press("+");
    await app.keyboard.press("0");
    await shows("scale(1)");
    await viewer.getByRole("button", { name: "Rotate" }).click();
    await shows("rotate(90deg)");
    await viewer.getByRole("button", { name: "Close image viewer" }).click();
    await expect(viewer).toHaveCount(0);
  });
});
