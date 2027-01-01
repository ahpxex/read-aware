/**
 * Plugins change the library page without a line of the app changed for them: a
 * column of filters beside the books, a timeline in place of the covers, pages
 * made from the shelf's own parts, and a bookcase drawn from nothing.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { join } from "node:path";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  closeSettings,
  coverOf,
  goTo,
  installPluginFolder,
  leaveReader,
  openBook,
  openSettings,
  openSettingsPage,
} from "./ui";

const PLUGINS = join(import.meta.dir, "shelf-plugins");
const SHELF = { name: "Shelf view" } as const;

describe("plugins on the shelf", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.karamazov.file, BOOKS.berger.file] });
  });
  afterAll(() => app?.close());

  const cover = (book: keyof typeof BOOKS) => coverOf(app, BOOKS[book].title);
  const filters = () => app.getByRole("region", { name: "Filters" });
  const author = (book: keyof typeof BOOKS) => filters().getByRole("button", { name: BOOKS[book].author });
  const layout = async (name: string) => {
    await app.getByRole("button", SHELF).click();
    await app.getByRole("group", { name: "Layout" }).getByRole("button", { name, exact: true }).click();
    await app.keyboard.press("Escape");
  };
  const fromMore = async (name: string) => {
    await app.getByRole("button", { name: "More", exact: true }).click();
    await app.getByRole("button", { name, exact: true }).click();
  };

  test("before it is installed, a plugin says where on the app it will stand", async () => {
    await app.standIns.queue("dialog.open", [join(PLUGINS, "filters")]);
    const settings = await openSettings(app, "Plugins");
    await settings.getByRole("button", { name: "Install plugin" }).click();
    await app.getByRole("menuitem", { name: "From folder…" }).click();
    const consent = app.getByRole("dialog", { name: "Install Shelf Filters?" });
    const where = consent.getByRole("region", { name: "Where it appears" });
    await expect(where.getByText("Left of the books")).toBeVisible();
    await expect(where.getByText("You can also put it here: Right of the books")).toBeVisible();
    await consent.getByRole("button", { name: "Install", exact: true }).click();
    await expect(app.getByRole("status").filter({ hasText: "Shelf Filters installed" })).toBeVisible();
    await closeSettings(app);
  });

  test("a column beside the books filters them, and says what they are filtered by", async () => {
    const column = (await filters().boundingBox())!;
    const book = (await cover("refactoring").boundingBox())!;
    assert(column.x + column.width).toBeLessThan(book.x);
    await author("refactoring").click();
    await expect(cover("karamazov")).toHaveCount(0);
    await expect(cover("refactoring")).toBeVisible();
    await expect(author("refactoring")).toHaveAttribute("aria-current", "true");
    await author("berger").click();
    await expect(cover("berger")).toBeVisible();
    await expect(app.getByText("2 of 3 books")).toBeVisible();
    await app.getByRole("button", { name: "Show all" }).click();
    await expect(cover("karamazov")).toBeVisible();
    await expect(author("refactoring")).not.toHaveAttribute("aria-current", "true");
  });

  test("the reader puts it on the other side, or nowhere", async () => {
    await app.getByRole("button", SHELF).click();
    const around = app.getByRole("group", { name: "Around the books" });
    await around.getByText("Filters · Right of the books").click();
    await around.getByText("Filters · Left of the books").click();
    await app.keyboard.press("Escape");
    await expect(filters()).toHaveCount(1);
    await expect(async () => {
      const column = (await filters().boundingBox())!;
      const book = (await cover("refactoring").boundingBox())!;
      assert(column.x).toBeGreaterThan(book.x + book.width);
    }).toPass();
    const settings = await openSettingsPage(app, "Customize", "On the app’s pages");
    await settings.getByRole("switch", { name: "Filters · Right of the books" }).click();
    await settings.getByRole("switch", { name: "Filters · Left of the books" }).click();
    await closeSettings(app);
  });

  test("a timeline takes the covers’ place, and its books are books of the shelf", async () => {
    await installPluginFolder(app, join(PLUGINS, "timeline"), "Shelf Timeline");
    await closeSettings(app);
    await layout("Timeline");
    const month = new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" }).format(new Date());
    await expect(app.getByRole("heading", { name: month })).toBeVisible();
    // The column works on it as on the covers.
    await author("refactoring").click();
    await expect(cover("karamazov")).toHaveCount(0);
    // The column answers a moment after the books: until then a press still means what it said before.
    await expect(author("refactoring")).toHaveAttribute("aria-current", "true");
    await author("refactoring").click();
    await expect(cover("karamazov")).toBeVisible();
    await fromMore("Select books");
    await app.getByRole("button", { name: "Select all" }).click();
    await expect(app.getByText("3 selected")).toBeVisible();
    await app.getByRole("button", { name: "Done" }).click();
    await openBook(app, cover("refactoring"));
    await leaveReader(app);
    await expect(app.getByRole("heading", { name: month })).toBeVisible();
    await layout("Grid");
    await expect(app.getByRole("heading", { name: month })).toHaveCount(0);
  });

  test("a page made of the shelf’s own parts looks like the shelf, and keeps what it looks at to itself", async () => {
    const here = await cover("refactoring").boundingBox();
    await installPluginFolder(app, join(PLUGINS, "my-shelf"), "My Shelf");
    await closeSettings(app);
    await fromMore("The same shelf");
    await expect(app.getByRole("region", { name: "The same shelf" })).toBeVisible();
    // Nothing of another plugin's stands on it until the reader has it stand there.
    await expect(async () => {
      assert((await cover("refactoring").boundingBox())!.y).toBeCloseTo(here!.y, 0);
    }).toPass();
    await layout("List");
    await goTo(app, "Library");
    await app.getByRole("button", SHELF).click();
    await expect(
      app.getByRole("group", { name: "Layout" }).getByRole("button", { name: "Grid", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await app.keyboard.press("Escape");
  });

  test("a plugin’s page takes the library page’s place when the reader says so, and gives it back", async () => {
    const settings = await openSettingsPage(app, "Customize", "On the app’s pages");
    await settings.getByRole("combobox", { name: "Library page" }).click();
    await app.getByRole("option", { name: "My desk" }).click();
    await closeSettings(app);
    const desk = () => app.getByRole("heading", { name: "On my desk" });
    await expect(desk()).toBeVisible();
    await app.getByRole("button", { name: /^Star Refactoring/ }).click();
    await expect(cover("refactoring")).toHaveCount(2);
    app = await app.restart();
    await expect(desk()).toBeVisible({ timeout: 20_000 });
    await fromMore("Back to ReadAware’s library page");
    await expect(desk()).toHaveCount(0);
    await expect(cover("refactoring")).toHaveCount(1);
  });

  test("a bookcase drawn by its plugin is the whole page, and the way back to ours is not in it", async () => {
    await installPluginFolder(app, join(PLUGINS, "wooden-shelf"), "Wooden Shelf");
    await closeSettings(app);
    await fromMore("Bookcase");
    const bookcase = app.getByTitle("Bookcase", { exact: true });
    // What is in a drawing is out of reach from here, as it is for the app: that it goes from edge to edge
    // and down to the end of the window, with no title over it and nothing to scroll around it.
    const fillsThePage = () =>
      expect(async () => {
        const box = (await bookcase.boundingBox())!;
        const window = await app.evaluate(() => ({ width: innerWidth, height: innerHeight }));
        assert(box.x).toBe(0);
        assert(box.width).toBe(window.width);
        assert(box.y).toBeLessThan(80);
        assert(box.y + box.height).toBe(window.height);
      }).toPass();
    await fillsThePage();
    await expect(app.getByRole("heading", { name: "Bookcase" })).toHaveCount(0);
    const settings = await openSettingsPage(app, "Customize", "On the app’s pages");
    await settings.getByRole("combobox", { name: "Library page" }).click();
    await app.getByRole("option", { name: "Bookcase" }).click();
    await closeSettings(app);
    await goTo(app, "Library");
    await fillsThePage();
    await fromMore("Back to ReadAware’s library page");
    await expect(bookcase).toHaveCount(0);
    await expect(cover("refactoring")).toBeVisible();
  });
});
