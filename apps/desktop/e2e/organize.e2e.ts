import { afterAll, beforeAll, describe, test } from "bun:test";
import { type App, expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import { BOOKS, coverOf } from "./ui";

/** The "More" menu of the shelf's toolbar, then one of its entries. */
async function shelfMore(app: App, entry: "Select books" | "Manage tags"): Promise<void> {
  await app.getByRole("button", { name: "More", exact: true }).click();
  await app.getByRole("button", { name: entry, exact: true }).click();
}

/** Opens a book's details from its info button; the caller closes them. */
async function openDetails(app: App, title: string | RegExp) {
  const name = typeof title === "string" ? `Info about ${title}` : new RegExp(`^Info about ${title.source.slice(1)}`);
  await app.getByRole("button", { name }).first().click();
  const details = app.getByRole("dialog", { name: "Book details" });
  await expect(details).toBeVisible();
  return details;
}

async function closeDetails(app: App): Promise<void> {
  const details = app.getByRole("dialog", { name: "Book details" });
  await details.getByRole("button", { name: "Close" }).click();
  await expect(details).toHaveCount(0);
}

describe("organizing the shelf", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file, BOOKS.karamazov.file] });
  });
  afterAll(() => app?.close());

  test("tags and rates several books at once", async () => {
    await shelfMore(app, "Select books");
    await coverOf(app, BOOKS.refactoring.title).click();
    await coverOf(app, BOOKS.berger.title).click();
    await expect(coverOf(app, BOOKS.refactoring.title)).toHaveAttribute("aria-pressed", "true");
    await expect(coverOf(app, BOOKS.karamazov.title)).not.toHaveAttribute("aria-pressed", "true");
    await expect(app.getByText("2 selected", { exact: true })).toBeVisible();

    await app.getByRole("button", { name: "Edit selected books" }).click();
    const edit = app.getByRole("dialog", { name: "Edit 2 books" });
    const tags = edit.getByRole("combobox", { name: "Add tags" });
    await tags.fill("to-reread");
    await tags.press("Enter");
    await expect(edit.getByRole("button", { name: "Remove to-reread" })).toBeVisible();
    // Half a star per step: four steps make two stars.
    const rating = edit.getByRole("slider", { name: "Rating" });
    for (let step = 0; step < 4; step++) await rating.press("ArrowRight");
    await expect(rating).toHaveAttribute("aria-valuetext", "2 stars");
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(edit).toHaveCount(0);
    // Saving ends the selection.
    await expect(app.getByText("2 selected", { exact: true })).toHaveCount(0);

    for (const title of [BOOKS.refactoring.title, BOOKS.berger.title]) {
      const details = await openDetails(app, title);
      await expect(details.getByRole("button", { name: "Remove to-reread" })).toBeVisible();
      await expect(details.getByRole("slider", { name: "Your rating" })).toHaveAttribute("aria-valuetext", "2 stars");
      await closeDetails(app);
    }
    const untouched = await openDetails(app, BOOKS.karamazov.title);
    await expect(untouched.getByRole("button", { name: "Remove to-reread" })).toHaveCount(0);
    await closeDetails(app);
  });

  test("renames a tag on every book that has it", async () => {
    await shelfMore(app, "Manage tags");
    const manager = app.getByRole("dialog", { name: "Tags" });
    await expect(manager.getByText("2 books", { exact: true })).toBeVisible();
    await manager.getByRole("button", { name: "Rename to-reread" }).click();
    await manager.getByRole("textbox", { name: "New name for to-reread" }).fill("revisit");
    await manager.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(manager.getByText("revisit", { exact: true })).toBeVisible();
    await expect(manager.getByText("to-reread", { exact: true })).toHaveCount(0);
    await manager.getByRole("button", { name: "Close" }).click();
    await expect(manager).toHaveCount(0);

    for (const title of [BOOKS.refactoring.title, BOOKS.berger.title]) {
      const details = await openDetails(app, title);
      await expect(details.getByRole("button", { name: "Remove revisit" })).toBeVisible();
      await closeDetails(app);
    }
  });

  test("tags one book from its details and removes the tag again", async () => {
    const details = await openDetails(app, BOOKS.karamazov.title);
    const tags = details.getByRole("combobox", { name: "Tags" });
    await tags.fill("classics");
    await tags.press("Enter");
    const remove = details.getByRole("button", { name: "Remove classics" });
    await expect(remove).toBeVisible();
    await closeDetails(app);

    const reopened = await openDetails(app, BOOKS.karamazov.title);
    await reopened.getByRole("button", { name: "Remove classics" }).click();
    await expect(reopened.getByRole("button", { name: "Remove classics" })).toHaveCount(0);
    await closeDetails(app);
  });

  test("files a book into a new collection from its context menu", async () => {
    await coverOf(app, BOOKS.refactoring.title).click({ button: "right" });
    await app.getByRole("menuitem", { name: "Add to collection…" }).click();
    const add = app.getByRole("dialog", { name: "Add 1 book to…" });
    await add.getByRole("textbox", { name: "New collection" }).fill("Software design");
    await add.getByRole("button", { name: "Create" }).click();
    await expect(add).toHaveCount(0);

    // The book moves off the top shelf into the collection's tile.
    const tile = app.getByRole("button", { name: /^Software design 1 book / });
    await expect(tile).toBeVisible();
    await expect(coverOf(app, BOOKS.refactoring.title)).toHaveCount(0);
    await tile.click();
    await expect(app.getByRole("heading", { name: "Software design", level: 2 })).toBeVisible();
    await expect(coverOf(app, BOOKS.refactoring.title)).toBeVisible();
    await expect(coverOf(app, BOOKS.berger.title)).toHaveCount(0);
  });

  test("renames the collection", async () => {
    await app.getByRole("button", { name: "Rename collection" }).click();
    const name = app.getByRole("textbox", { name: "Collection name" });
    await name.fill("Design");
    await name.press("Enter");
    await expect(app.getByRole("heading", { name: "Design", level: 2 })).toBeVisible();
    await app.getByRole("button", { name: "All books" }).click();
    await expect(app.getByRole("button", { name: /^Design 1 book / })).toBeVisible();
  });

  test("deleting the collection keeps its books", async () => {
    await app.getByRole("button", { name: /^Design 1 book / }).click();
    await app.getByRole("button", { name: "Delete collection" }).click();
    const confirm = app.getByRole("dialog", { name: "Delete collection?" });
    await expect(confirm).toContainText("The books stay in your library");
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(app.getByRole("button", { name: /^Design 1 book / })).toHaveCount(0);
    await expect(coverOf(app, BOOKS.refactoring.title)).toBeVisible();
  });

  test("the tags, ratings and collections survive a restart", async () => {
    await shelfMore(app, "Select books");
    await coverOf(app, BOOKS.berger.title).click();
    await app.getByRole("button", { name: "Add selected to collection" }).click();
    const add = app.getByRole("dialog", { name: "Add 1 book to…" });
    await add.getByRole("textbox", { name: "New collection" }).fill("Questions");
    await add.getByRole("button", { name: "Create" }).click();
    await expect(app.getByRole("button", { name: /^Questions 1 book / })).toBeVisible();

    app = await app.restart();
    await expect(app.getByRole("button", { name: /^Questions 1 book / })).toBeVisible();
    const details = await openDetails(app, BOOKS.refactoring.title);
    await expect(details.getByRole("button", { name: "Remove revisit" })).toBeVisible();
    await expect(details.getByRole("slider", { name: "Your rating" })).toHaveAttribute("aria-valuetext", "2 stars");
    await closeDetails(app);
  });
});
