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

  test("reading stats count the time spent in a book", async () => {
    await openBook(app, BOOKS.refactoring.title);
    await app.keyboard.press("ArrowRight");
    await Bun.sleep(READING_TIME_MS);
    // Leaving the book records the session.
    await backToShelf(app);

    await app.getByRole("button", { name: "Reading stats" }).click();
    await expect(app.getByRole("heading", { name: "Reading stats", level: 2 })).toBeVisible();
    await expect(app.getByText(/^<1m across 1 book · 1-day streak$/)).toBeVisible();
    const week = app.getByRole("tabpanel", { name: "Week" });
    await expect(app.getByRole("tab", { name: "Week" })).toHaveAttribute("aria-selected", "true");
    await expect(
      week.getByRole("button", {
        name: new RegExp(`^${escapeRegExp(BOOKS.refactoring.title)} Martin Fowler <1m Time`),
      }),
    ).toBeVisible();

    await app.getByRole("tab", { name: "All" }).click();
    await expect(
      app
        .getByRole("tabpanel", { name: "All" })
        .getByRole("button", { name: new RegExp(`^${escapeRegExp(BOOKS.refactoring.title)} `) }),
    ).toBeVisible();

    // A book's row leads back into it.
    await app
      .getByRole("tabpanel", { name: "All" })
      .getByRole("button", { name: new RegExp(`^${escapeRegExp(BOOKS.refactoring.title)} `) })
      .click();
    await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 20_000 });
    // Leaving it leads back to the stats.
    await backToShelf(app);
    await expect(app.getByRole("tab", { name: "Week" })).toBeVisible();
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
