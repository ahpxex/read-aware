import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type LaunchedApp, type Locator } from "@ahpx/understudy";
import { launchReadAware, REPO_ROOT } from "./readaware";
import { BOOKS, backToShelf, closeSettings, escapeRegExp, openBook, openSettings } from "./ui";

/** How long the reader reads before leaving the book: the stats count active reading time. */
const READING_TIME_MS = 2_000;

const APP_VERSION = (
  JSON.parse(readFileSync(join(REPO_ROOT, "apps/desktop/src-tauri/tauri.conf.json"), "utf8")) as { version: string }
).version;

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

/** Opens the built-in Reminders plugin's page, which Plugins lists. */
async function openRemindersPage(app: LaunchedApp): Promise<Locator> {
  const settings = await openSettings(app, "Plugins");
  await settings.getByRole("button", { name: /^Reminders/ }).click();
  await expect(settings.getByRole("heading", { name: "Reminders", level: 1 })).toBeVisible();
  return settings;
}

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

  test("the Reminders plugin creates a weekly reminder, turns it off, edits it and deletes it", async () => {
    const settings = await openRemindersPage(app);
    await expect(settings.getByText(/^No reminders yet\./)).toBeVisible();
    await settings.getByRole("button", { name: "New reminder" }).click();
    await settings.getByRole("textbox", { name: "Title" }).fill("Read chapter 4");
    await settings.getByRole("button", { name: "Weekly" }).click();
    const days = settings.getByRole("group", { name: "On" });
    // Today's weekday starts checked; pick Monday and Sunday alone.
    for (const day of ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]) {
      const box = days.getByRole("checkbox", { name: day });
      if (day === "Mon" || day === "Sun") await box.check();
      else await box.uncheck();
    }
    await settings.getByRole("combobox", { name: "Time — Hours" }).click();
    await app.getByRole("listbox").getByRole("option", { name: "07" }).click();
    await settings.getByRole("combobox", { name: "Time — Minutes" }).click();
    await app.getByRole("listbox").getByRole("option", { name: "30" }).click();
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    const row = settings.getByRole("button", { name: /^Read chapter 4 Mon, Sun at 7:30 AM · next (Sun|Mon), / });
    await expect(row).toBeVisible();

    await row.click();
    const on = settings.getByRole("switch", { name: "On", exact: true });
    await on.click();
    await expect(on).not.toBeChecked();
    await settings.getByRole("button", { name: "Edit", exact: true }).click();
    await settings.getByRole("textbox", { name: "Title" }).fill("Read chapter 5");
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    await expect(settings.getByRole("button", { name: "Read chapter 5 Mon, Sun at 7:30 AM · off" })).toBeVisible();

    await settings.getByRole("button", { name: /^Read chapter 5 / }).click();
    await settings.getByRole("button", { name: "Delete reminder" }).click();
    await expect(settings.getByText(/^No reminders yet\./)).toBeVisible();
    await closeSettings(app);
  });

  test("this device rings reminders only while the Reminders plugin runs", async () => {
    const provided = () => app.invoke<string | null>("get_kv", { key: "device:reminders-provider" });
    await expect(async () => assert(await provided()).toBe("true")).toPass();
    let toggle = (await openSettings(app, "Plugins")).getByRole("switch", { name: "Enable Reminders" });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(async () => assert(await provided()).toBe("false")).toPass();
    await closeSettings(app);

    toggle = (await openSettings(app, "Plugins")).getByRole("switch", { name: "Enable Reminders" });
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(async () => assert(await provided()).toBe("true")).toPass();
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

  test("Escape in the Reminders editor closes its time list, then Settings", async () => {
    const settings = await openRemindersPage(app);
    await settings.getByRole("button", { name: "New reminder" }).click();
    await settings.getByRole("combobox", { name: "Time — Hours" }).click();
    const hours = app.getByRole("listbox");
    await expect(hours).toBeVisible();
    // One layer per press: the hour list, then Settings with the editor in it.
    await app.keyboard.press("Escape");
    await expect(hours).toHaveCount(0);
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
