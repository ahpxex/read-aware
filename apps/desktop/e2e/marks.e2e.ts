import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import { BOOKS, backToShelf, bookPage, clickWords, goToChapter3, openBook } from "./ui";
import { VERTICAL_BOOK, writeVerticalBook } from "./vertical-book";

/**
 * Marking a passage of the book, and changing the mark, from each place that
 * offers it: the bar over selected words, the bar over a mark, and the row at
 * the top of a passage's note card. Every control of the three is pressed on a
 * mark as it is a moment after it was made, not only on one the book opened
 * with, and faster than the page can hear back from the store.
 */

const EPIGRAPH = "“If it stinks, change it.”";
const BYLINE = "by Kent Beck and Martin Fowler";
const COLORS = ["yellow", "green", "blue", "pink"] as const;

type Row = { id: string; type: string; text: string; color?: string; style?: string; content?: string };

const epigraph = (app: App) => bookPage(app).getByText(/^“If it stinks, change it\.”/);
const byline = (app: App) => bookPage(app).getByText(BYLINE);
const cardOf = (app: App) => app.getByRole("group", { name: "Notes on this passage" });
const markBar = (app: App) => app.getByRole("toolbar", { name: "Actions for the mark" });
const selectionBar = (app: App) => app.getByRole("toolbar", { name: "Actions for the selection" });
const press = (place: Locator, name: string) => place.getByRole("button", { name, exact: true }).click();

/** The marks and notes in the app's store. */
const rows = (app: App, type: "highlight" | "note") =>
  app.invoke<Row[]>("annotations_list", { bookId: null }).then((all) => all.filter((row) => row.type === type));

/** The store holds exactly these marks, as "text style color". */
async function expectMarks(app: App, wanted: string[]): Promise<void> {
  await expect(async () => {
    const marks = await rows(app, "highlight");
    assert(marks.map(({ text, style, color }) => `${text} ${style} ${color}`).sort()).toEqual([...wanted].sort());
  }).toPass();
}

/** The card's row shows this mark, or none. */
async function expectShown(card: Locator, style: "Highlight" | "Underline" | null, color?: string): Promise<void> {
  for (const name of ["Highlight", "Underline"]) {
    await expect(card.getByRole("button", { name, exact: true })).toHaveAttribute(
      "aria-pressed",
      String(name === style),
    );
  }
  for (const name of COLORS) {
    await expect(card.getByRole("button", { name: `Recolor ${name}` })).toHaveAttribute(
      "aria-pressed",
      String(style !== null && name === color),
    );
  }
  await expect(card.getByRole("button", { name: "Remove mark" })).toHaveCount(style ? 1 : 0);
}

async function openCard(app: App, paragraph: Locator, words: string): Promise<Locator> {
  await paragraph.selectText({ text: words });
  await press(selectionBar(app), "Add a note");
  await expect(cardOf(app)).toBeVisible();
  return cardOf(app);
}

async function closeCard(app: App): Promise<void> {
  await press(cardOf(app), "Done");
  await expect(cardOf(app)).toHaveCount(0);
}

describe("marking a passage", () => {
  let app: LaunchedApp;

  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
  });
  afterAll(async () => {
    await app?.close();
  });

  test("the note card marks its passage, restyles it, takes each color and lets it go", async () => {
    const card = await openCard(app, epigraph(app), EPIGRAPH);
    await expectShown(card, null);
    await press(card, "Highlight");
    await expectShown(card, "Highlight", "yellow");
    await press(card, "Underline");
    await expectShown(card, "Underline", "yellow");
    for (const color of ["green", "blue", "pink", "yellow"]) {
      await press(card, `Recolor ${color}`);
      await expectShown(card, "Underline", color);
      await expectMarks(app, [`${EPIGRAPH} underline ${color}`]);
    }
    await press(card, "Highlight");
    await expectShown(card, "Highlight", "yellow");
    await expectMarks(app, [`${EPIGRAPH} highlight yellow`]);
    await press(card, "Remove mark");
    await expectShown(card, null);
    await expectMarks(app, []);
    await closeCard(app);
  });

  test("a mark taken off comes back with Undo, on the page and in the card, as it was", async () => {
    const card = await openCard(app, epigraph(app), EPIGRAPH);
    await press(card, "Recolor green");
    await press(card, "Underline");
    await expectMarks(app, [`${EPIGRAPH} underline green`]);
    await press(card, "Remove mark");
    await expectMarks(app, []);
    // One notice for the passage, however often its mark was made and taken off.
    await app.getByRole("button", { name: "Undo" }).click();
    await expectShown(card, "Underline", "green");
    await expectMarks(app, [`${EPIGRAPH} underline green`]);
    await press(card, "Remove mark");
    await expectMarks(app, []);
    await closeCard(app);
  });

  test("a color alone marks the passage too, and one press after another each counts", async () => {
    const card = await openCard(app, epigraph(app), EPIGRAPH);
    // No waiting between them: the page has not heard back from the store.
    await press(card, "Recolor green");
    await press(card, "Underline");
    await press(card, "Recolor blue");
    await press(card, "Highlight");
    await press(card, "Recolor pink");
    await press(card, "Underline");
    await expectShown(card, "Underline", "pink");
    await expectMarks(app, [`${EPIGRAPH} underline pink`]);
    // Removed and made again at once.
    await press(card, "Remove mark");
    await press(card, "Highlight");
    await expectShown(card, "Highlight", "pink");
    await expectMarks(app, [`${EPIGRAPH} highlight pink`]);
    await press(card, "Remove mark");
    await expectShown(card, null);
    await expectMarks(app, []);
    await closeCard(app);
  });

  test("a mark just made from the selection's bar takes a color and is removed from its own bar", async () => {
    await byline(app).selectText({ text: BYLINE });
    await press(selectionBar(app), "Underline");
    await expect(selectionBar(app)).toHaveCount(0);
    for (const color of ["blue", "green"]) {
      await clickWords(byline(app), BYLINE);
      await press(markBar(app), `Recolor ${color}`);
      await expect(markBar(app)).toHaveCount(0);
      await expectMarks(app, [`${BYLINE} underline ${color}`]);
    }
    // The line lies past the letters, and a press on it is a press on the mark.
    await clickWords(bookPage(app).locator("p").filter({ hasText: BYLINE }), BYLINE, "line");
    await press(markBar(app), "Remove");
    await expect(markBar(app)).toHaveCount(0);
    await expectMarks(app, []);
  });

  test("marking the same words twice keeps one mark", async () => {
    await byline(app).selectText({ text: BYLINE });
    await selectionBar(app).getByRole("button", { name: "Highlight", exact: true }).dblclick();
    await expect(selectionBar(app)).toHaveCount(0);
    await expectMarks(app, [`${BYLINE} highlight green`]);
    await byline(app).selectText({ text: BYLINE });
    await press(selectionBar(app), "Underline");
    await expectMarks(app, [`${BYLINE} underline green`]);
  });

  test("the card of a marked passage changes that mark, and its note is written over and over", async () => {
    await clickWords(byline(app), BYLINE);
    await press(markBar(app), "Add a note");
    const card = cardOf(app);
    await expectShown(card, "Underline", "green");
    const field = card.getByRole("textbox", { name: "Your note" });
    await field.fill("The authors");
    await press(card, "Recolor pink");
    await expectShown(card, "Underline", "pink");
    await expect(field).toHaveValue("The authors");
    await closeCard(app);
    for (const text of ["Two authors", "Both authors"]) {
      // A passage with a note opens its card at once.
      await clickWords(byline(app), BYLINE);
      await card.getByRole("button", { name: "Edit note" }).click();
      await field.fill(text);
      await closeCard(app);
      await expect(async () => {
        assert((await rows(app, "note")).map(({ content }) => content)).toEqual([text]);
      }).toPass();
    }
    await expectMarks(app, [`${BYLINE} underline pink`]);
  });

  test("a mark from an earlier day changes as one just made does", async () => {
    await backToShelf(app);
    app = await app.restart();
    await openBook(app, BOOKS.refactoring.title);
    await clickWords(byline(app), BYLINE);
    const card = cardOf(app);
    await expectShown(card, "Underline", "pink");
    await press(card, "Highlight");
    await press(card, "Recolor yellow");
    await expectShown(card, "Highlight", "yellow");
    await press(card, "Remove mark");
    await expectShown(card, null);
    await expectMarks(app, []);
    // The note stays without its mark.
    assert((await rows(app, "note")).map(({ content }) => content)).toEqual(["Both authors"]);
    await closeCard(app);
  });
});

describe("marking a passage of a vertical book", () => {
  let app: LaunchedApp;
  const dir = mkdtempSync(join(tmpdir(), "readaware-vertical-"));

  beforeAll(async () => {
    app = await launchReadAware({ library: [writeVerticalBook(dir)] });
    await openBook(app, VERTICAL_BOOK.title);
  });
  afterAll(async () => {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("an underline runs beside the column, and a press on it opens the mark", async () => {
    const { verse } = VERTICAL_BOOK;
    const paragraph = bookPage(app).getByText(verse);
    await paragraph.selectText({ text: verse });
    await press(selectionBar(app), "Underline");
    await expectMarks(app, [`${verse} underline yellow`]);
    const line = app.locator("line");
    await expect(line).toHaveCount(1);
    const [x1, y1, x2, y2] = await Promise.all(["x1", "y1", "x2", "y2"].map((end) => line.getAttribute(end)));
    assert(x1).toBe(x2);
    // As long as the sixteen characters are, and not a stroke under the last of them.
    const column = await paragraph.boundingBox();
    assert(Number(y2) - Number(y1)).toBeGreaterThan(column!.width * 5);
    await clickWords(paragraph, verse, "line");
    await press(markBar(app), "Remove");
    await expect(line).toHaveCount(0);
    await expectMarks(app, []);
  });
});
