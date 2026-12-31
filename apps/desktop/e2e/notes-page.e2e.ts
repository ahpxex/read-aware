/** The Notes page: finding a mark among the books', going to its passage, deleting it, and bringing marks in from other readers. */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  backToShelf,
  bookPage,
  DILEMMA,
  FIRST_EDITION,
  goTo,
  goToChapter3,
  openBook,
  selectPassage,
} from "./ui";

const REFACTORING = BOOKS.refactoring.title;

/** A Kindle's "My Clippings.txt": marks in a book of the shelf, and in one that is not on it. */
const CLIPPINGS = [
  `${REFACTORING} (Martin Fowler)`,
  "- Your Highlight on page 27 | Location 419-420 | Added on Tuesday, February 19, 2019 7:32:33 PM",
  "",
  "Grandma Beck, discussing child-rearing philosophy",
  "==========",
  `${REFACTORING} (Martin Fowler)`,
  "- Your Highlight on page 28 | Location 430-431 | Added on Tuesday, February 19, 2019 7:35:00 PM",
  "",
  "These words are in no edition of the book.",
  "==========",
  `${REFACTORING} (Martin Fowler)`,
  "- Your Bookmark on page 30 | Location 450 | Added on Tuesday, February 19, 2019 7:40:00 PM",
  "",
  "",
  "==========",
  "Dune (Herbert, Frank)",
  "- Your Highlight on page 5 | Location 60-61 | Added on Wednesday, February 20, 2019 9:00:00 AM",
  "",
  "Fear is the mind-killer.",
  "==========",
  "",
].join("\r\n");

const marks = (app: App) => app.invoke<Array<{ type: string; text: string }>>("annotations_list", { bookId: null });

describe("the Notes page", () => {
  let app: LaunchedApp;
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-notes-page-"));
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file] });
    await openBook(app, REFACTORING);
    await goToChapter3(app);
    await selectPassage(app, DILEMMA, "the dilemma");
    await app.getByRole("button", { name: "Highlight", exact: true }).click();
    await selectPassage(app, FIRST_EDITION, "the first edition");
    await app.getByRole("button", { name: "Add a note" }).click();
    const card = app.getByRole("group", { name: "Notes on this passage" });
    await card.getByRole("textbox", { name: "Your note" }).fill("Compare with the second");
    await card.getByRole("textbox", { name: "Your note" }).press("ControlOrMeta+Enter");
    await expect(card).toHaveCount(0);
    await backToShelf(app);
    await goTo(app, "Notes");
  });
  afterAll(async () => {
    await app?.close();
    rmSync(files, { recursive: true, force: true });
  });

  const books = () => app.getByRole("navigation", { name: "Books" });
  const row = (text: string) => app.getByRole("button", { name: new RegExp(`^“${text}”`) });

  test("shows the marks, the notes, or what a search finds in either", async () => {
    const show = app.getByRole("group", { name: "Show" });
    await expect(row("the dilemma")).toBeVisible();
    await expect(row("the first edition")).toBeVisible();
    await show.getByRole("button", { name: /^Notes/ }).click();
    await expect(row("the dilemma")).toHaveCount(0);
    await expect(row("the first edition")).toContainText("Compare with the second");
    await show.getByRole("button", { name: /^Highlights/ }).click();
    await expect(row("the first edition")).toHaveCount(0);
    await show.getByRole("button", { name: /^All/ }).click();

    await app.getByRole("button", { name: "Search highlights and notes" }).click();
    const search = app.getByRole("searchbox", { name: "Search highlights and notes" });
    // The words of a note find its passage.
    await search.fill("second");
    await expect(row("the dilemma")).toHaveCount(0);
    await expect(row("the first edition")).toBeVisible();
    await search.fill("nothing like this");
    await expect(app.getByText("Nothing matches “nothing like this”.")).toBeVisible();
    // Escape puts the search away and stays on the page.
    await search.press("Escape");
    await expect(search).toHaveCount(0);
    await expect(row("the dilemma")).toBeVisible();
  });

  test("narrows to one book and opens a mark at its passage", async () => {
    await books()
      .getByRole("button", { name: new RegExp(`^${REFACTORING}`) })
      .click();
    await expect(app.getByRole("heading", { name: REFACTORING, level: 2 })).toBeVisible();
    await row("the first edition").click();
    await expect(bookPage(app).getByText(FIRST_EDITION)).toBeInViewport({ timeout: 20_000 });
    await backToShelf(app);
    await goTo(app, "Notes");

    // Under All books, a book's own heading narrows the page to it as well.
    await books()
      .getByRole("button", { name: /^All books/ })
      .click();
    const all = app.getByRole("region", { name: "All books" });
    await all.getByRole("button", { name: `${REFACTORING} Martin Fowler` }).click();
    await expect(app.getByRole("region", { name: REFACTORING })).toBeVisible();
    await books()
      .getByRole("button", { name: /^All books/ })
      .click();
    await row("the dilemma").click();
    await expect(bookPage(app).getByText(DILEMMA)).toBeInViewport({ timeout: 20_000 });
    await backToShelf(app);
    await goTo(app, "Notes");
  });

  test("brings in the marks of a Kindle, each to its passage, once", async () => {
    const file = join(files, "My Clippings.txt");
    writeFileSync(file, CLIPPINGS);
    const dialog = app.getByRole("dialog", { name: "Import highlights and notes" });
    const start = async () => {
      await app.getByRole("button", { name: "Import from another app" }).click();
      await app.standIns.queue("dialog.open", [file]);
      await dialog.getByRole("button", { name: "Choose files…" }).click();
    };
    await start();
    // The book on the shelf is recognized; the other goes where the reader says, or nowhere.
    await expect(dialog.getByRole("button", { name: `Import into ${REFACTORING}` })).toBeVisible();
    const other = dialog.getByRole("button", { name: "Import into Don’t import" });
    await other.click();
    const picker = app.getByRole("dialog", { name: "Import into" });
    await picker.getByRole("combobox", { name: "Search your library" }).fill("提问");
    await picker.getByRole("option", { name: BOOKS.berger.title }).click();
    await expect(dialog.getByRole("button", { name: /^Import into 如何用提问/ })).toBeVisible();
    await dialog.getByRole("button", { name: /^Import into 如何用提问/ }).click();
    await picker.getByRole("option", { name: "Don’t import" }).click();
    await expect(dialog.getByText("1 bookmark has no passage and isn’t imported.")).toBeVisible();
    await dialog.getByRole("button", { name: "Import", exact: true }).click();
    await expect(dialog.getByText("1 placed in its book")).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByText(/^1 kept without a place in the text/)).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toHaveCount(0);

    await expect(row("These words are in no edition of the book.")).toBeVisible();
    await row("Grandma Beck, discussing child-rearing philosophy").click();
    await expect(bookPage(app).getByText(/Grandma Beck, discussing child-rearing/)).toBeInViewport({ timeout: 20_000 });
    await backToShelf(app);
    await goTo(app, "Notes");

    await start();
    await dialog.getByRole("button", { name: "Import", exact: true }).click();
    await expect(dialog.getByText("2 already in your library")).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole("button", { name: "Close" }).last().click();
    assert((await marks(app)).filter(({ text }) => text.startsWith("Grandma"))).toHaveLength(1);
  });

  test("a file with nothing to import, and leaving before choosing one, change nothing", async () => {
    const before = await marks(app);
    const dialog = app.getByRole("dialog", { name: "Import highlights and notes" });
    await app.getByRole("button", { name: "Import from another app" }).click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);

    const file = join(files, "bookmarks only.txt");
    writeFileSync(file, CLIPPINGS.split("==========\r\n")[2]! + "==========\r\n");
    await app.getByRole("button", { name: "Import from another app" }).click();
    await app.standIns.queue("dialog.open", [file]);
    await dialog.getByRole("button", { name: "Choose files…" }).click();
    await expect(dialog.getByText("There are no highlights or notes in this file to import.")).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toHaveCount(0);
    assert(await marks(app)).toEqual(before);
  });

  test("deletes a mark from the list and from its book", async () => {
    // Its row alone, so that the one Delete is its own.
    await app.getByRole("button", { name: "Search highlights and notes" }).click();
    const search = app.getByRole("searchbox", { name: "Search highlights and notes" });
    await search.fill("dilemma");
    await expect(row("the first edition")).toHaveCount(0);
    await app.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(row("the dilemma")).toHaveCount(0);
    // Taken back while the notice is there, then deleted for good.
    await app.getByRole("button", { name: "Undo" }).click();
    await expect(row("the dilemma")).toBeVisible();
    await app.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(row("the dilemma")).toHaveCount(0);
    await search.press("Escape");
    assert((await marks(app)).some(({ text }) => text === "the dilemma")).toBe(false);
    await expect(row("the first edition")).toBeVisible();
  });

  test("a book whose last mark is deleted stays open on the page, and says it has none", async () => {
    await books()
      .getByRole("button", { name: new RegExp(`^${REFACTORING}`) })
      .click();
    const left = app.getByRole("region", { name: REFACTORING }).getByRole("button", { name: "Delete", exact: true });
    await expect(async () => {
      if ((await left.count()) > 0) await left.first().click();
      await expect(left).toHaveCount(0, { timeout: 500 });
    }).toPass();
    const entry = books().getByRole("button", { name: new RegExp(`^${REFACTORING}`) });
    await expect(entry).toContainText("0");
    await entry.click();
    await expect(app.getByRole("heading", { name: REFACTORING, level: 2 })).toBeVisible();
    await books()
      .getByRole("button", { name: /^All books/ })
      .click();
    await expect(entry).toHaveCount(0);
  });
});
