import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import { BOOKS, backToShelf, bookPage, coverOf, escapeRegExp } from "./ui";

/** Vertical order of the elements on screen, top first. */
async function topToBottom(...locators: Locator[]): Promise<number[]> {
  const tops = await Promise.all(locators.map(async (locator) => (await locator.boundingBox())?.y ?? Number.NaN));
  return tops.map((_, index) => index).sort((a, b) => tops[a] - tops[b]);
}

describe("the library shelf", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file] });
  });
  afterAll(() => app?.close());

  const shelfView = () => app.getByRole("button", { name: "Shelf view" });
  const viewOption = (group: string, option: string) =>
    app.getByRole("group", { name: group }).getByRole("button", { name: option, exact: true });

  test("lists every imported book with its author", async () => {
    await expect(coverOf(app, BOOKS.refactoring.title)).toBeVisible();
    await expect(coverOf(app, BOOKS.berger.title)).toBeVisible();
    await expect(app.getByText(BOOKS.refactoring.author, { exact: true }).first()).toBeVisible();
    await expect(app.getByText(BOOKS.berger.author, { exact: true }).first()).toBeVisible();
  });

  test("stars a book and unstars it", async () => {
    const star = app.getByRole("button", { name: `Star ${BOOKS.refactoring.title}`, exact: true });
    const unstar = app.getByRole("button", { name: `Unstar ${BOOKS.refactoring.title}`, exact: true });
    await star.click();
    await expect(unstar).toHaveAttribute("aria-pressed", "true");
    await unstar.click();
    await expect(star).toBeVisible();
    await expect(unstar).toHaveCount(0);
  });

  test("lists books as rows with their reading status", async () => {
    await shelfView().click();
    await viewOption("Layout", "List").click();
    await app.keyboard.press("Escape");
    const row = app.getByRole("button", {
      name: new RegExp(`^${escapeRegExp(BOOKS.refactoring.title)} cover .*Not started$`),
    });
    await expect(row).toBeVisible();
    await expect(
      app.getByRole("button", { name: `Export the original file of ${BOOKS.refactoring.title}` }),
    ).toBeVisible();
  });

  test("sorts by title and by the author's sort name", async () => {
    // Shelve 沃伦·贝格尔 as "Berger, Warren", so author order puts the book before Martin Fowler's.
    await app.getByRole("button", { name: /^Info about 如何用提问解决问题/ }).click();
    const details = app.getByRole("dialog", { name: "Book details" });
    await details.getByRole("button", { name: "Edit" }).click();
    await details.getByRole("textbox", { name: "Sort author as" }).fill("Berger, Warren");
    await details.getByRole("button", { name: "Save" }).click();
    await details.getByRole("button", { name: "Close" }).click();
    await expect(details).toHaveCount(0);

    const refactoring = coverOf(app, BOOKS.refactoring.title);
    const berger = coverOf(app, BOOKS.berger.title);
    await shelfView().click();
    await viewOption("Sort by", "Title").click();
    await expect(viewOption("Sort by", "Title")).toHaveAttribute("aria-pressed", "true");
    assert(await topToBottom(refactoring, berger)).toEqual([0, 1]);
    await viewOption("Sort by", "Author").click();
    await expect(viewOption("Sort by", "Author")).toHaveAttribute("aria-pressed", "true");
    assert(await topToBottom(refactoring, berger)).toEqual([1, 0]);
    await app.keyboard.press("Escape");
  });

  test("finds a book by its author in the command palette and opens it", async () => {
    await app.keyboard.press("ControlOrMeta+K");
    const palette = app.getByRole("dialog", { name: "Search everything…" });
    await palette.getByRole("combobox").fill("fowler");
    const result = palette.getByRole("option", { name: `${BOOKS.refactoring.title} ${BOOKS.refactoring.author}` });
    await expect(result).toBeVisible();
    // The book itself comes before the places in it that name its author.
    await expect(palette.getByRole("option", { selected: true })).toContainText(BOOKS.refactoring.title);
    await app.keyboard.press("Enter");
    await expect(palette).toHaveCount(0);
    await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 20_000 });
    await backToShelf(app);
  });

  test("walks the command palette's results with the arrow keys", async () => {
    await app.getByRole("button", { name: "Search", exact: true }).click();
    const palette = app.getByRole("dialog", { name: "Search everything…" });
    const field = palette.getByRole("combobox");
    await field.fill("go to");
    const chosen = palette.getByRole("option", { selected: true });
    const first = await chosen.innerText();
    await field.press("ArrowDown");
    await expect(chosen).toHaveCount(1);
    const second = await chosen.innerText();
    assert(second).not.toBe(first);
    await field.press("ArrowUp");
    await expect(chosen).toHaveText(first);
    // Words nothing matches say so; Escape puts the palette away.
    await field.fill("no such thing anywhere");
    await expect(palette.getByText("No matches for “no such thing anywhere”")).toBeVisible();
    await field.press("Escape");
    await expect(palette).toHaveCount(0);
  });
});
