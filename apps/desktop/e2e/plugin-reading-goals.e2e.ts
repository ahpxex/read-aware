/**
 * Daily Goal shows how much of the day's reading is done, once the reader has
 * it stand somewhere: on the shelf, in the stats, and at the foot of the page.
 */
import { afterAll, beforeAll, describe } from "bun:test";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware, raBinary, REPO_ROOT, run } from "./readaware";
import { commitHistory } from "./seams";
import { dayAgo, openStats, read } from "./stats-page";
import { BOOKS, closeSettings, goTo, installRepoPlugin, openBook, openPluginPage, openSettingsPage } from "./ui";

const NAME = "Daily Goal";

describe("the Daily Goal plugin", () => {
  let app: LaunchedApp;
  let bookId: string;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
    const listed = await run([raBinary(), "--data-dir", app.profile.dataDir, "books", "list", "--json"], REPO_ROOT);
    bookId = (JSON.parse(listed) as { books: { id: string }[] }).books[0]!.id;
    await commitHistory(app, [read(bookId, dayAgo(2), 45), read(bookId, dayAgo(1), 30), read(bookId, dayAgo(0), 12)]);
    await installRepoPlugin(app, "reading-goals", NAME);
  });
  afterAll(() => app?.close());

  const goal = () => app.getByRole("region", { name: "Today’s goal" });

  test("installed, it stands on the shelf, and the reader has it stand elsewhere too", async () => {
    await expect(goal()).toBeVisible();
    const settings = await openSettingsPage(app, "Customize", "On the app’s pages");
    const on = (page: string) =>
      settings.getByRole("region", { name: page, exact: true }).getByRole("switch", { name: "Today’s goal" });
    await expect(on("Library")).toBeChecked();
    await expect(on("Stats")).not.toBeChecked();
    await on("Stats").click();
    await closeSettings(app);
    await expect(goal().getByRole("progressbar", { name: "12 of 30 min" })).toBeVisible();
    await expect(goal().getByText("18 min to go · 2 days in a row")).toBeVisible();
  });

  test("it stands in the stats too, and is there from the start of the next run", async () => {
    await openStats(app);
    await expect(goal().getByText("12 of 30 min")).toBeVisible();
    await goTo(app, "Library");
    app = await app.restart();
    await expect(goal().getByText("12 of 30 min")).toBeVisible({ timeout: 20_000 });
  });

  test("a sitting moves it on while it is in view, up to the goal", async () => {
    await commitHistory(app, [read(bookId, dayAgo(0), 8)]);
    await expect(goal().getByText("20 of 30 min")).toBeVisible({ timeout: 10_000 });
    const page = await openPluginPage(app, NAME);
    const minutes = page.getByRole("spinbutton", { name: "Minutes a day" });
    await minutes.fill("20");
    await minutes.press("Tab");
    await closeSettings(app);
    await expect(goal().getByText("Goal met for today · 3 days in a row")).toBeVisible();
  });

  test("the reader's footer tells of it", async () => {
    const settings = await openSettingsPage(app, "Customize", "Reader header & footer");
    await settings.getByRole("switch", { name: "Show header and footer" }).click();
    await settings.getByRole("list", { name: "Not shown" }).getByRole("button", { name: "Show Today’s goal" }).click();
    await closeSettings(app);
    await openBook(app, BOOKS.refactoring.title);
    await expect(app.getByLabel("Footer", { exact: true })).toHaveText(/Goal met for today/, { timeout: 20_000 });
  });
});
