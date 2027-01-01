/** A plugin that deletes books: the reader is asked by the app, and what they keep stays. */
import { afterAll, beforeAll, describe } from "bun:test";
import { join } from "node:path";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import { BOOKS, closeSettings, coverOf, installPluginFolder } from "./ui";

describe("a plugin that deletes books", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({
      library: [BOOKS.refactoring.file, BOOKS.berger.file],
      // The plugin hears that the reader kept the books, and lets it fail.
      errors: [/plugin\/declined|The reader kept it/],
    });
    await installPluginFolder(app, join(import.meta.dir, "clearing-plugin"), "Clear Out");
    await closeSettings(app);
  });
  afterAll(() => app?.close());

  const clear = async () => {
    await app.getByRole("button", { name: "Search", exact: true }).click();
    const palette = app.getByRole("dialog").filter({ has: app.getByRole("combobox") });
    await palette.getByRole("combobox").fill("Clear the shelf");
    await palette.getByRole("option", { name: /^Clear the shelf/ }).click();
  };
  const question = () => app.getByRole("dialog", { name: "Remove 1 book?" });

  test("what the reader keeps stays, and they are asked once", async () => {
    await clear();
    await expect(question().getByText("Clear Out is asking for this.")).toBeVisible();
    await question().getByRole("button", { name: "Keep book" }).click();
    await expect(question()).toHaveCount(0);
    await expect(coverOf(app, BOOKS.refactoring.title)).toBeVisible();
    await expect(coverOf(app, BOOKS.berger.title)).toBeVisible();
    await expect(app.getByText("The shelf is clear")).toHaveCount(0);
  });

  test("what the reader agrees to is removed, and the next question is another one", async () => {
    await clear();
    // One by one it asked for two: the second waited for the answer to the first.
    await expect(question().getByText("Clear Out is asking for this.")).toBeVisible();
    const gone = (await question().getByText(BOOKS.refactoring.title).isVisible()) ? "refactoring" : "berger";
    const kept = gone === "berger" ? "refactoring" : "berger";
    await question().getByRole("button", { name: "Remove book" }).click();
    await expect(question().getByText(BOOKS[kept].title)).toBeVisible();
    await question().getByRole("button", { name: "Keep book" }).click();
    await expect(question()).toHaveCount(0);
    await expect(coverOf(app, BOOKS[gone].title)).toHaveCount(0);
    await expect(coverOf(app, BOOKS[kept].title)).toBeVisible();
  });
});
