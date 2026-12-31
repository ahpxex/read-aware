import { afterAll, beforeAll, describe } from "bun:test";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import { BOOKS, coverOf } from "./ui";

describe("a book's details", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file] });
  });
  afterAll(() => app?.close());

  const details = () => app.getByRole("dialog", { name: "Book details" });

  test("show the metadata read from the file", async () => {
    await app.getByRole("button", { name: `Info about ${BOOKS.refactoring.title}`, exact: true }).click();
    await expect(details().getByRole("heading", { name: BOOKS.refactoring.title })).toBeVisible();
    await expect(
      details().getByRole("button", { name: /^Information: EPUB · Addison-Wesley Professional · 2018/ }),
    ).toBeVisible();
    await expect(details().getByRole("progressbar", { name: "Progress" })).toBeVisible();
    await expect(details().getByText("Not started")).toBeVisible();
  });

  test("edit the title, and the shelf follows", async () => {
    await details().getByRole("button", { name: "Edit" }).click();
    const title = details().getByRole("textbox", { name: "Title", exact: true });
    await expect(title).toHaveValue(BOOKS.refactoring.title);
    await expect(details().getByRole("textbox", { name: "Publisher" })).toHaveValue("Addison-Wesley Professional");
    await title.fill("Refactoring (2nd ed.)");
    await details().getByRole("button", { name: "Save" }).click();
    await expect(details().getByRole("heading", { name: "Refactoring (2nd ed.)" })).toBeVisible();
    await details().getByRole("button", { name: "Close" }).click();
    await expect(details()).toHaveCount(0);
    await expect(coverOf(app, "Refactoring (2nd ed.)")).toBeVisible();
    await expect(coverOf(app, BOOKS.refactoring.title)).toHaveCount(0);
  });

  test("a book keeps a title: without one nothing is saved, and the field says so", async () => {
    await app.getByRole("button", { name: "Info about Refactoring (2nd ed.)", exact: true }).click();
    await details().getByRole("button", { name: "Edit" }).click();
    const title = details().getByRole("textbox", { name: "Title", exact: true });
    await title.fill("");
    await details().getByRole("button", { name: "Save" }).click();
    await expect(details().getByText("A book needs a title.")).toBeVisible();
    await expect(title).toBeFocused();
    await details().getByRole("button", { name: "Cancel" }).click();
    await expect(details().getByRole("heading", { name: "Refactoring (2nd ed.)" })).toBeVisible();
    await details().getByRole("button", { name: "Close" }).click();
  });

  test("cancelling an edit keeps the saved values", async () => {
    await app.getByRole("button", { name: "Info about Refactoring (2nd ed.)", exact: true }).click();
    await details().getByRole("button", { name: "Edit" }).click();
    await details().getByRole("textbox", { name: "Title", exact: true }).fill("Something else");
    await details().getByRole("button", { name: "Cancel" }).click();
    await expect(details().getByRole("heading", { name: "Refactoring (2nd ed.)" })).toBeVisible();
    await details().getByRole("button", { name: "Close" }).click();
    await expect(coverOf(app, "Something else")).toHaveCount(0);
  });

  test("removing a book asks first, then takes it off the shelf", async () => {
    const remove = app.getByRole("button", { name: /^Remove 如何用提问解决问题/ });
    const confirm = app.getByRole("dialog", { name: "Remove book?" });

    await remove.click();
    await expect(
      confirm.getByText(/^Its highlights, notes and bookmarks are deleted with .* This can’t be undone\.$/),
    ).toBeVisible();
    await confirm.getByRole("button", { name: "Keep book" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(coverOf(app, BOOKS.berger.title)).toBeVisible();

    await remove.click();
    await confirm.getByRole("button", { name: "Remove book", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(coverOf(app, BOOKS.berger.title)).toHaveCount(0);
    await expect(coverOf(app, "Refactoring (2nd ed.)")).toBeVisible();
  });

  test("the edit and the removal survive a restart", async () => {
    app = await app.restart();
    await expect(coverOf(app, "Refactoring (2nd ed.)")).toBeVisible();
    await expect(app.getByRole("button", { name: /^Info about / })).toHaveCount(1);
  });
});
