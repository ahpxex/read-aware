/**
 * More Groupings divides the shelf by what is known of the books' own files:
 * their language, their decade and publisher. One of the groups can be shown
 * alone, and the grouping outlives the plugin being switched off.
 */
import { afterAll, beforeAll, describe } from "bun:test";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import { BOOKS, closeSettings, coverOf, installRepoPlugin, openSettings } from "./ui";

describe("the More Groupings plugin", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.karamazov.file, BOOKS.berger.file] });
    await installRepoPlugin(app, "shelf-groups", "More Groupings");
  });
  afterAll(() => app?.close());

  const groupBy = async (grouping: string) => {
    await app.getByRole("button", { name: "Shelf view" }).click();
    await app.getByRole("group", { name: "Group by" }).getByRole("button", { name: grouping, exact: true }).click();
    await app.keyboard.press("Escape");
  };
  const group = (name: string) => app.getByRole("button", { name: new RegExp(`^${name}\\s*\\d+$`) });

  test("the shelf is grouped by language, by decade and by publisher", async () => {
    await expect(coverOf(app, BOOKS.berger.title)).toBeVisible();
    await groupBy("Language");
    // What a file says of its book is read shortly after its import.
    await expect(group("Chinese")).toHaveText("Chinese 2", { timeout: 30_000 });
    await expect(group("English")).toHaveText("English 1");
    await groupBy("Decade");
    await expect(group("2020s")).toHaveText("2020s 1");
    await expect(group("2010s")).toHaveText("2010s 2");
    await groupBy("Publisher");
    await expect(group("上海译文出版社")).toBeVisible();
    await expect(group("Addison-Wesley Professional")).toBeVisible();
  });

  test("one group is shown alone, and its heading or Escape leads back", async () => {
    await groupBy("Language");
    await group("Chinese").click();
    await expect(coverOf(app, BOOKS.karamazov.title)).toBeVisible();
    await expect(coverOf(app, BOOKS.refactoring.title)).toHaveCount(0);
    await group("Chinese").click();
    await expect(coverOf(app, BOOKS.refactoring.title)).toBeVisible();
    await group("English").click();
    await expect(coverOf(app, BOOKS.karamazov.title)).toHaveCount(0);
    await app.keyboard.press("Escape");
    await expect(coverOf(app, BOOKS.karamazov.title)).toBeVisible();
  });

  test("the shelf is flat while the plugin is off, and grouped again when it is back", async () => {
    const turn = async () => {
      const settings = await openSettings(app, "Plugins");
      await settings.getByRole("switch", { name: "Enable More Groupings", exact: true }).click();
      await closeSettings(app);
    };
    await turn();
    await expect(group("Chinese")).toHaveCount(0);
    await expect(coverOf(app, BOOKS.refactoring.title)).toBeVisible();
    await turn();
    await expect(group("Chinese")).toBeVisible();
  });
});
