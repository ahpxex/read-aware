/** What each button and menu of the shelf does to the books, in both layouts, and that taking a step back changes nothing. */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { dropOn, letGo, pickUp } from "./drag";
import { launchReadAware } from "./readaware";
import { BOOKS, closeDetails, coverOf, openDetails } from "./ui";

const REFACTORING = BOOKS.refactoring.title;

async function shelfMore(app: App, entry: "Select books" | "Manage tags"): Promise<void> {
  await app.getByRole("button", { name: "More", exact: true }).click();
  await app.getByRole("button", { name: entry, exact: true }).click();
}

async function layout(app: App, name: "List" | "Grid"): Promise<void> {
  await app.getByRole("button", { name: "Shelf view" }).click();
  const choice = app.getByRole("button", { name, exact: true });
  await choice.click();
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await app.keyboard.press("Escape");
  await expect(choice).toHaveCount(0);
}

const LAUNCH = { library: [BOOKS.refactoring.file, BOOKS.berger.file, BOOKS.karamazov.file] };

describe("the rows of the list", () => {
  let app: LaunchedApp;
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-shelf-"));
  beforeAll(async () => {
    app = await launchReadAware(LAUNCH);
    await layout(app, "List");
  });
  afterAll(async () => {
    await app?.close();
    rmSync(files, { recursive: true, force: true });
  });

  test("star, export and describe their book with their own buttons", async () => {
    await app.getByRole("button", { name: `Star ${REFACTORING}`, exact: true }).click();
    await expect(app.getByRole("button", { name: `Unstar ${REFACTORING}`, exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    const target = join(files, "row.epub");
    await app.standIns.queue("dialog.save", target);
    await app.getByRole("button", { name: `Export the original file of ${REFACTORING}` }).click();
    await expect(app.getByRole("status").filter({ hasText: "Export finished" })).toBeVisible();
    assert(readFileSync(target).equals(readFileSync(BOOKS.refactoring.file))).toBe(true);

    const details = await openDetails(app, REFACTORING);
    await expect(details.getByRole("heading", { name: REFACTORING })).toBeVisible();
    await closeDetails(app);
  });

  test("their context menu does the same, and starts a selection with its book in it", async () => {
    const row = coverOf(app, REFACTORING);
    const menu = app.getByRole("menu", { name: "Book actions" });
    await row.click({ button: "right" });
    await app.getByRole("menuitem", { name: "Unstar", exact: true }).click();
    await expect(app.getByRole("button", { name: `Star ${REFACTORING}`, exact: true })).toHaveCount(1);
    await expect(menu).toHaveCount(0);

    await row.click({ button: "right" });
    await app.getByRole("menuitem", { name: "Book info" }).click();
    await closeDetails(app);

    await row.click({ button: "right" });
    await app.getByRole("menuitem", { name: "Select", exact: true }).click();
    await expect(app.getByText("1 selected", { exact: true })).toBeVisible();
    await expect(row).toHaveAttribute("aria-pressed", "true");
    // While selecting, a press on a row takes it in and out instead of opening the book.
    await coverOf(app, BOOKS.berger.title).click();
    await expect(app.getByText("2 selected", { exact: true })).toBeVisible();
    await row.click();
    await expect(app.getByText("1 selected", { exact: true })).toBeVisible();
    await app.getByRole("button", { name: "Done", exact: true }).click();
    await expect(app.getByText("1 selected", { exact: true })).toHaveCount(0);
  });

  test("remove their book once it is confirmed", async () => {
    const remove = app.getByRole("button", { name: /^Remove 如何用提问解决问题/ });
    const confirm = app.getByRole("dialog", { name: "Remove book?" });
    await remove.click();
    await confirm.getByRole("button", { name: "Keep book" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(coverOf(app, BOOKS.berger.title)).toBeVisible();

    await remove.click();
    await confirm.getByRole("button", { name: "Remove book", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(coverOf(app, BOOKS.berger.title)).toHaveCount(0);
  });

  test("the selected books are removed together, once it is confirmed", async () => {
    await shelfMore(app, "Select books");
    await app.getByRole("button", { name: "Select all" }).click();
    await expect(app.getByText("2 selected", { exact: true })).toBeVisible();
    // Taking every book takes the button's name along: it lets them all go now.
    await app.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(app.getByText("0 selected", { exact: true })).toBeVisible();
    await app.getByRole("button", { name: "Select all" }).click();

    const confirm = app.getByRole("dialog", { name: "Remove 2 books?" });
    await app.getByRole("button", { name: "Remove selected" }).click();
    await confirm.getByRole("button", { name: "Keep books" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(app.getByText("2 selected", { exact: true })).toBeVisible();

    await app.getByRole("button", { name: "Remove selected" }).click();
    await confirm.getByRole("button", { name: "Remove books", exact: true }).click();
    await expect(app.getByText("Import your first book")).toBeVisible();
    app = await app.restart();
    await expect(app.getByText("Import your first book")).toBeVisible();
  });
});

describe("editing books and their tags", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware(LAUNCH);
  });
  afterAll(() => app?.close());

  const editAll = async (): Promise<Locator> => {
    await shelfMore(app, "Select books");
    await app.getByRole("button", { name: "Select all" }).click();
    await app.getByRole("button", { name: "Edit selected books" }).click();
    return app.getByRole("dialog", { name: "Edit 3 books" });
  };
  const save = async (edit: Locator) => {
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(edit).toHaveCount(0);
  };
  const more = async (edit: Locator, field: string, action: string) => {
    await edit.getByRole("button", { name: `More for ${field}` }).click();
    await app.getByRole("menuitem", { name: action }).click();
  };

  test("several books take a series, a publisher and a rating, and lose them again", async () => {
    let edit = await editAll();
    // Nothing chosen yet, nothing to save.
    await expect(edit.getByRole("button", { name: "Save" })).toBeDisabled();
    await edit.getByRole("textbox", { name: "Series" }).fill("Winter reading");
    await edit.getByRole("textbox", { name: "Publisher" }).fill("The press");
    await edit.getByRole("slider", { name: "Rating" }).press("ArrowRight");
    await save(edit);
    let details = await openDetails(app, BOOKS.karamazov.title);
    await expect(details).toContainText("Winter reading");
    await expect(details.getByRole("slider", { name: "Your rating" })).toHaveAttribute("aria-valuetext", "0.5 stars");
    await closeDetails(app);

    edit = await editAll();
    await expect(edit.getByRole("textbox", { name: "Series" })).toHaveAttribute("placeholder", "Winter reading");
    await more(edit, "Series", "Empty on every book");
    await expect(edit.getByRole("textbox", { name: "Series" })).toHaveAttribute("placeholder", "Emptied on all");
    await more(edit, "Publisher", "Use the automatic value on every book");
    await expect(edit.getByRole("textbox", { name: "Publisher" })).toHaveAttribute("placeholder", "Automatic on all");
    // A change of mind before saving: this field and the ratings stay as they are.
    await more(edit, "Language", "Empty on every book");
    await edit.getByRole("button", { name: "Keep each book’s own value" }).last().click();
    await edit.getByRole("button", { name: "Clear ratings" }).click();
    await expect(edit.getByText("Every rating will be cleared.")).toBeVisible();
    await edit.getByRole("button", { name: "Keep ratings" }).click();
    await expect(edit.getByText("Every rating will be cleared.")).toHaveCount(0);
    await save(edit);

    details = await openDetails(app, REFACTORING);
    await expect(details).not.toContainText("Winter reading");
    await expect(details.getByRole("slider", { name: "Your rating" })).toHaveAttribute("aria-valuetext", "0.5 stars");
    await details.getByRole("button", { name: "Edit" }).click();
    await expect(details.getByRole("textbox", { name: "Series", exact: true })).toHaveValue("");
    await expect(details.getByRole("textbox", { name: "Publisher" })).toHaveValue("Addison-Wesley Professional");
    await expect(details.getByRole("textbox", { name: "Language" })).toHaveValue(/^en/);
    await details.getByRole("button", { name: "Cancel" }).click();
    await closeDetails(app);

    edit = await editAll();
    await edit.getByRole("button", { name: "Clear ratings" }).click();
    await save(edit);
    details = await openDetails(app, REFACTORING);
    await expect(details.getByRole("slider", { name: "Your rating" })).not.toHaveAttribute(
      "aria-valuetext",
      "0.5 stars",
    );
    await closeDetails(app);
  });

  test("a tag is taken off the selected books, or off every book by the tag manager", async () => {
    let edit = await editAll();
    const tags = edit.getByRole("combobox", { name: "Add tags" });
    for (const tag of ["first", "second", "third"]) {
      await tags.fill(tag);
      await tags.press("Enter");
    }
    await save(edit);

    edit = await editAll();
    const first = edit.getByRole("checkbox", { name: "first (3/3)" });
    const second = edit.getByRole("checkbox", { name: "second (3/3)" });
    await first.click();
    await second.click();
    await second.click();
    await expect(first).toBeChecked();
    await expect(second).not.toBeChecked();
    await save(edit);

    await shelfMore(app, "Manage tags");
    const manager = app.getByRole("dialog", { name: "Tags" });
    await expect(manager.getByText("first", { exact: true })).toHaveCount(0);
    await manager.getByRole("button", { name: "Rename second" }).click();
    await manager.getByRole("textbox", { name: "New name for second" }).fill("other");
    await manager.getByRole("button", { name: "Cancel" }).click();
    await expect(manager.getByText("second", { exact: true })).toBeVisible();

    await manager.getByRole("button", { name: "Remove second" }).click();
    await expect(manager.getByText("Take “second” off every book that has it?")).toBeVisible();
    await manager.getByRole("button", { name: "Cancel" }).click();
    await manager.getByRole("button", { name: "Remove second" }).click();
    await manager.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(manager.getByText("second", { exact: true })).toHaveCount(0);

    // A name another tag has makes one tag of the two.
    await manager.getByRole("button", { name: "Close" }).click();
    let details = await openDetails(app, REFACTORING);
    await details.getByRole("combobox", { name: "Tags" }).fill("fourth");
    await details.getByRole("combobox", { name: "Tags" }).press("Enter");
    await expect(details.getByRole("button", { name: "Remove fourth" })).toBeVisible();
    await closeDetails(app);
    await shelfMore(app, "Manage tags");
    await manager.getByRole("button", { name: "Rename fourth" }).click();
    await manager.getByRole("textbox", { name: "New name for fourth" }).fill("Third");
    await expect(manager.getByText("“third” already exists: the two tags will become one.")).toBeVisible();
    await manager.getByRole("button", { name: "Merge" }).click();
    await expect(manager.getByRole("button", { name: /^Rename / })).toHaveCount(1);
    await manager.getByRole("button", { name: "Close" }).click();
    details = await openDetails(app, REFACTORING);
    await expect(details.getByRole("button", { name: /^Remove (second|third|fourth)$/i })).toHaveCount(1);
    await closeDetails(app);
  });

  test("a book's authors and description are edited, and go back to what the file says", async () => {
    const details = await openDetails(app, REFACTORING);
    await details.getByRole("button", { name: "Edit" }).click();
    const authors = details.getByRole("textbox", { name: "Authors" });
    const description = details.getByRole("textbox", { name: "Description" });
    const original = await description.inputValue();
    await authors.fill("Martin Fowler, Kent Beck");
    await description.fill("The second edition, in JavaScript.");
    await details.getByRole("button", { name: "Save" }).click();
    await expect(details.getByText("Martin Fowler, Kent Beck", { exact: true }).first()).toBeVisible();

    await details.getByRole("button", { name: "Edit" }).click();
    await expect(description).toHaveValue("The second edition, in JavaScript.");
    // Authors come first in the form, the description last.
    await details.getByRole("button", { name: "Use the automatic value" }).last().click();
    await details.getByRole("button", { name: "Use the automatic value" }).first().click();
    await details.getByRole("button", { name: "Save" }).click();
    await expect(details.getByText("Martin Fowler", { exact: true }).first()).toBeVisible();
    await details.getByRole("button", { name: "Edit" }).click();
    await expect(authors).toHaveValue("Martin Fowler");
    await expect(authors).toBeVisible();
    assert(await description.inputValue()).toBe(original);
    await details.getByRole("button", { name: "Cancel" }).click();
    await closeDetails(app);
  });
});

describe("collections", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware(LAUNCH);
  });
  afterAll(() => app?.close());

  const tile = (name: string, books: string) => app.getByRole("button", { name: new RegExp(`^${name} ${books} `) });
  /** A drop zone has no role: nobody reaches it but with a drag. */
  const dock = (label: string) => app.locator("body > div.fixed span").filter({ hasText: new RegExp(`^${label}$`) });
  const allBooks = () => app.getByRole("button", { name: "All books" }).click();
  const addTo = async (title: string | RegExp) => {
    await coverOf(app, title).click({ button: "right" });
    await app.getByRole("menuitem", { name: "Add to collection…" }).click();
    return app.getByRole("dialog", { name: "Add 1 book to…" });
  };

  test("a book dragged onto another makes a collection of the two", async () => {
    const dragged = coverOf(app, REFACTORING);
    await pickUp(dragged);
    await expect(app.getByText("New collection", { exact: true })).toBeVisible();
    // Let go over nothing, it stays where it was.
    await letGo(dragged);
    await expect(app.getByText("New collection", { exact: true })).toHaveCount(0);

    await pickUp(dragged);
    await dropOn(coverOf(app, BOOKS.berger.title), dragged);
    const create = app.getByRole("dialog", { name: "New collection for 2 books" });
    await create.getByRole("textbox").fill("Work");
    await create.getByRole("textbox").press("Enter");
    await expect(create).toHaveCount(0);
    await expect(tile("Work", "2 books")).toBeVisible();
    await expect(dragged).toHaveCount(0);
  });

  test("a book is put into a collection from the list of them, by a drop on its tile, and by a drop in the dock", async () => {
    let add = await addTo(BOOKS.karamazov.title);
    await add.getByRole("button", { name: "Work", exact: true }).click();
    await expect(add).toHaveCount(0);
    await expect(tile("Work", "3 books")).toBeVisible();

    const takeOut = async () => {
      await tile("Work", "3 books").click();
      add = await addTo(BOOKS.karamazov.title);
      await add.getByRole("button", { name: "Remove from collection" }).click();
      await expect(coverOf(app, BOOKS.karamazov.title)).toHaveCount(0);
      await allBooks();
      await expect(tile("Work", "2 books")).toBeVisible();
    };
    const book = coverOf(app, BOOKS.karamazov.title);
    await takeOut();
    await pickUp(book);
    await dropOn(tile("Work", "2 books"), book);
    await expect(tile("Work", "3 books")).toBeVisible();

    await takeOut();
    await pickUp(book);
    await dropOn(dock("Work"), book);
    await expect(tile("Work", "3 books")).toBeVisible();
  });

  test("inside a collection the dock takes a book out of it, into a new one, or off the shelf", async () => {
    await tile("Work", "3 books").click();
    const book = coverOf(app, BOOKS.karamazov.title);
    await pickUp(book);
    await dropOn(dock("Remove from collection"), book);
    await expect(book).toHaveCount(0);

    const berger = coverOf(app, BOOKS.berger.title);
    await pickUp(berger);
    await dropOn(dock("New collection"), berger);
    const create = app.getByRole("dialog", { name: "New collection for 1 book" });
    await create.getByRole("textbox").fill("Questions");
    await create.getByRole("button", { name: "Create" }).click();
    await expect(berger).toHaveCount(0);
    await allBooks();
    await expect(tile("Questions", "1 book")).toBeVisible();
    await expect(tile("Work", "1 book")).toBeVisible();

    await pickUp(book);
    await dropOn(dock("Remove"), book);
    const confirm = app.getByRole("dialog", { name: "Remove 1 book?" });
    await confirm.getByRole("button", { name: "Keep book" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(book).toBeVisible();
    await pickUp(book);
    await dropOn(dock("Remove"), book);
    await confirm.getByRole("button", { name: "Remove book", exact: true }).click();
    await expect(book).toHaveCount(0);
  });

  test("Escape and Cancel leave a collection as it was", async () => {
    await tile("Work", "1 book").click();
    await app.getByRole("button", { name: "Rename collection" }).click();
    const name = app.getByRole("textbox", { name: "Collection name" });
    await name.fill("Something else");
    await name.press("Escape");
    await expect(app.getByRole("heading", { name: "Work", level: 2 })).toBeVisible();
    await app.getByRole("button", { name: "Delete collection" }).click();
    const confirm = app.getByRole("dialog", { name: "Delete collection?" });
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    await allBooks();
    await expect(tile("Work", "1 book")).toBeVisible();
  });
});
