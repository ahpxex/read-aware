import { afterAll, beforeAll, describe, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware, REPO_ROOT } from "./readaware";
import {
  BOOKS,
  backToShelf,
  bookPage,
  closeSettings,
  escapeRegExp,
  expectStillOpen,
  openBook,
  openSettings,
} from "./ui";

/** How long the reader reads before leaving the book: the stats count active reading time. */
const READING_TIME_MS = 2_000;

const APP_VERSION = (
  JSON.parse(readFileSync(join(REPO_ROOT, "apps/desktop/src-tauri/tauri.conf.json"), "utf8")) as { version: string }
).version;

describe("the app's other pages", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(() => app?.close());

  test("the stats have the time spent in a book, on its day and in its month's pile", async () => {
    await openBook(app, BOOKS.refactoring.title);
    await app.keyboard.press("ArrowRight");
    await Bun.sleep(READING_TIME_MS);
    // Leaving the book records the session.
    await backToShelf(app);

    await app.getByRole("button", { name: "Stats" }).click();
    await expect(app.getByRole("heading", { name: "Stats", level: 1 })).toBeAttached();
    const month = app.getByRole("tabpanel", { name: "Month" });
    await expect(app.getByRole("tab", { name: "Month" })).toHaveAttribute("aria-selected", "true");
    await expect(month.getByText("Read on 1 day, <1m in all.")).toBeVisible();

    // The day has the book's cover, and opened it has the book.
    const title = escapeRegExp(BOOKS.refactoring.title);
    const today = month.getByRole("button", { name: new RegExp(`, <1m, ${title}$`) });
    await today.click();
    await expect(today).toHaveAttribute("aria-pressed", "true");
    const ofToday = month.getByRole("button", { name: new RegExp(`^${title} <1m$`) });
    await expect(ofToday).toBeVisible();

    // In the year it lies in the pile of this month, which leads to the month.
    await app.getByRole("tab", { name: "Year" }).click();
    const year = app.getByRole("tabpanel", { name: "Year" });
    await expect(year.getByText(/^1 book opened, <1m in all\./)).toBeVisible();
    const spine = year.getByRole("button", { name: new RegExp(`^${title}, <1m$`) });
    await spine.click();
    await expect(spine).toHaveAttribute("aria-pressed", "true");
    await year.getByRole("button", { name: "Open", exact: true }).click();
    await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 20_000 });
    // Leaving the book leads back to the stats as they were.
    await backToShelf(app);
    await expect(app.getByRole("tab", { name: "Year" })).toHaveAttribute("aria-selected", "true");
    await expect(spine).toHaveAttribute("aria-pressed", "true");
    // The reader's own button of this name leaves with it.
    await expect(app.getByRole("button", { name: "Back to shelf" })).toHaveCount(1);
    await app.getByRole("button", { name: "Back to shelf" }).click();
    await expect(app.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();
  });

  test("Escape in a menu inside Settings closes only the menu", async () => {
    const settings = await openSettings(app, "General");
    await settings.getByRole("combobox", { name: "Language" }).click();
    const languages = app.getByRole("listbox");
    await expect(languages).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(languages).toHaveCount(0);
    await expectStillOpen(settings);
    await app.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
  });

  test("About shows the app's version", async () => {
    const settings = await openSettings(app, "About");
    await expect(settings.getByText(new RegExp(`^${escapeRegExp(APP_VERSION)} .* · Desktop$`))).toBeVisible();
    // Updates come from releases; a development build has none to check.
    await expect(settings.getByRole("button", { name: "Check for updates" })).toBeDisabled();
    await closeSettings(app);
  });

  test("Data & Sync shows where the library lives", async () => {
    const settings = await openSettings(app, "Data & Sync");
    await expect(settings.getByText(app.profile.dataDir, { exact: true })).toBeVisible();
    await closeSettings(app);
  });
});
