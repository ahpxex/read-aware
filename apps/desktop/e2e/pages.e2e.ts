import { afterAll, beforeAll, describe, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, type Locator } from "@ahpx/understudy";
import { launchReadAware, REPO_ROOT } from "./readaware";
import { BOOKS, backToShelf, escapeRegExp, openBook } from "./ui";

/** How long the reader reads before leaving the book: the stats count active reading time. */
const READING_TIME_MS = 2_000;

const APP_VERSION = (
  JSON.parse(readFileSync(join(REPO_ROOT, "apps/desktop/src-tauri/tauri.conf.json"), "utf8")) as { version: string }
).version;

async function openSettings(app: App, section: string) {
  await app.keyboard.press("ControlOrMeta+,");
  const settings = app.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: section }).click();
  await expect(settings.getByRole("heading", { name: section, level: 1 })).toBeVisible();
  return settings;
}

async function closeSettings(app: App): Promise<void> {
  const settings = app.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Close settings" }).click();
  await expect(settings).toHaveCount(0);
}

/**
 * A dialog that closes stays in the page through its exit animation (240 ms),
 * so a check right after the key press would pass either way: look once the
 * animation would be over.
 */
async function expectStillOpen(dialog: Locator): Promise<void> {
  await Bun.sleep(DIALOG_EXIT_MS);
  await expect(dialog).toHaveCount(1);
}

const DIALOG_EXIT_MS = 500;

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
    await app.getByRole("button", { name: "Back to shelf" }).click();
    await expect(app.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();
  });

  test("creates a weekly reminder, edits it, turns it off and deletes it", async () => {
    const settings = await openSettings(app, "Reminders");
    await expect(settings.getByRole("heading", { name: "No reminders yet" })).toBeVisible();
    await settings.getByRole("button", { name: "New reminder" }).click();
    const create = app.getByRole("dialog", { name: "New reminder" });
    await create.getByRole("textbox", { name: "Title" }).fill("Read chapter 4");
    await create.getByRole("button", { name: "Weekly" }).click();
    const days = create.getByRole("group", { name: "On" });
    // Today's weekday starts checked; pick Monday and Sunday alone.
    for (const day of ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]) {
      const box = days.getByRole("checkbox", { name: day });
      if (day === "Mon" || day === "Sun") await box.check();
      else await box.uncheck();
    }
    await create.getByRole("combobox", { name: "Time — Hour" }).click();
    await app.getByRole("listbox").getByRole("option", { name: "07" }).click();
    await create.getByRole("combobox", { name: "Time — Minute" }).click();
    await app.getByRole("listbox").getByRole("option", { name: "30" }).click();
    await create.getByRole("button", { name: "Save" }).click();
    await expect(create).toHaveCount(0);
    await expect(settings.getByText("Read chapter 4", { exact: true })).toBeVisible();
    await expect(settings.getByText(/^Mon, Sun at 7:30 AM · next (Sun|Mon), /)).toBeVisible();

    await settings.getByRole("button", { name: "More for “Read chapter 4”" }).click();
    await app.getByRole("menuitem", { name: "Edit" }).click();
    const edit = app.getByRole("dialog", { name: "Edit reminder" });
    await edit.getByRole("textbox", { name: "Title" }).fill("Read chapter 5");
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(edit).toHaveCount(0);
    await expect(settings.getByText("Read chapter 5", { exact: true })).toBeVisible();

    const on = settings.getByRole("switch", { name: "“Read chapter 5” on" });
    await on.click();
    await expect(on).not.toBeChecked();
    await expect(settings.getByText("Mon, Sun at 7:30 AM · off", { exact: true })).toBeVisible();

    await settings.getByRole("button", { name: "More for “Read chapter 5”" }).click();
    await app.getByRole("menuitem", { name: "Delete" }).click();
    await expect(settings.getByRole("heading", { name: "No reminders yet" })).toBeVisible();
    await closeSettings(app);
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

  test("Escape in the New reminder dialog closes only that dialog", async () => {
    const settings = await openSettings(app, "Reminders");
    await settings.getByRole("button", { name: "New reminder" }).click();
    const create = app.getByRole("dialog", { name: "New reminder" });
    await create.getByRole("combobox", { name: "Time — Hour" }).click();
    const hours = app.getByRole("listbox");
    await expect(hours).toBeVisible();
    // One layer per press: the hour list, then the dialog, then Settings.
    await app.keyboard.press("Escape");
    await expect(hours).toHaveCount(0);
    await expectStillOpen(create);
    await app.keyboard.press("Escape");
    await expect(create).toHaveCount(0);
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
