import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { readFileSync } from "node:fs";
import { type App, expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { FakeWebdav } from "./fake-webdav";
import { launchReadAware } from "./readaware";
import { storedInTheClear, SYNCED, syncButton, syncIndicator, syncStatus } from "./sync";
import {
  connectWebdav,
  installWebdav,
  NEW_PASSWORD,
  openWebdavSettings,
  PASSWORD,
  syncWebdav,
  USERNAME,
} from "./webdav";
import {
  BOOKS,
  backToShelf,
  bookPage,
  closeDetails,
  closeSettings,
  coverOf,
  goTo,
  goToChapter3,
  openBook,
  openDetails,
  openSettings,
  openSettingsPage,
  saveQuestion,
  clickWords,
} from "./ui";

/** Syncs through WebDAV until nothing waits to send; it syncs only when asked to. */
const syncNow = syncWebdav;

/** Renames a book in its details. */
async function renameBook(app: App, from: string, to: string): Promise<void> {
  const details = await openDetails(app, from);
  await details.getByRole("button", { name: "Edit" }).click();
  await details.getByRole("textbox", { name: "Title", exact: true }).fill(to);
  await details.getByRole("button", { name: "Save" }).click();
  await expect(details.getByRole("heading", { name: to })).toBeVisible();
  await closeDetails(app);
}

const byline = (app: App) => bookPage(app).getByText("by Kent Beck and Martin Fowler");

/** The marks of every book on the Notes page. */
function allMarks(app: App): Locator {
  return app.getByRole("region", { name: "All books" });
}

describe("two devices syncing through the reader's own WebDAV server", () => {
  let first: LaunchedApp;
  let second: LaunchedApp;
  const dav = FakeWebdav.start(USERNAME, PASSWORD);
  const stored = () => dav.files("/ReadAware");

  beforeAll(async () => {
    // The server fails for a while, and refuses the old password once it is changed.
    const errors = [/manual sync failed .* answered (503|401)/];
    [first, second] = await Promise.all([
      launchReadAware({ library: [BOOKS.refactoring.file], errors }),
      launchReadAware({ errors }),
    ]);
    await Promise.all([installWebdav(first), installWebdav(second)]);
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
    await dav.stop();
  });

  test("the first device sets the passphrase and stores only ciphertext on the server", async () => {
    await connectWebdav(first, dav, "fresh");
    const files = stored();
    const paths = [...files.keys()];
    assert(paths.some((path) => path.startsWith("/ReadAware/events/"))).toBe(true);
    assert(paths.some((path) => path.startsWith("/ReadAware/blobs/"))).toBe(true);
    // Neither the book's metadata nor its file appear in the clear.
    assert(storedInTheClear(files, ["Martin Fowler", "Refactoring: Improving", "application/epub+zip"])).toEqual([]);
    const epub = readFileSync(BOOKS.refactoring.file);
    assert([...files].filter(([, bytes]) => Buffer.from(bytes).equals(epub)).map(([path]) => path)).toEqual([]);
    // The book's file was written aside and moved into place whole, so an
    // upload cut halfway never leaves a torn copy where another device reads.
    assert(dav.moved.filter((path) => path.startsWith("/ReadAware/blobs/"))).not.toEqual([]);
    assert([...dav.files("/ReadAware/staging").keys()]).toEqual([]);
  });

  test("the second device joins with the same passphrase and gets the shelf, book file included", async () => {
    await expect(second.getByText("Import your first book")).toBeVisible();
    await connectWebdav(second, dav, "existing");
    await openBook(second, BOOKS.refactoring.title);
    await expect(bookPage(second).locator("body > *").first()).toBeAttached();
    await backToShelf(second);
  });

  test("a highlight made on one device reaches the other", async () => {
    await openBook(first, BOOKS.refactoring.title);
    await goToChapter3(first);
    await byline(first).selectText({ text: "Kent Beck" });
    await first.getByRole("button", { name: "Highlight", exact: true }).click();
    await backToShelf(first);
    await syncNow(first);
    assert(storedInTheClear(stored(), ["Kent Beck"])).toEqual([]);

    await syncNow(second);
    await goTo(second, "Notes");
    await expect(allMarks(second).getByRole("button", { name: /^“Kent Beck”/ })).toBeVisible();
    await goTo(second, "Library");
    await expect(coverOf(second, BOOKS.refactoring.title)).toBeVisible();
  });

  test("a change made on the second device comes back to the first", async () => {
    const details = await openDetails(second, BOOKS.refactoring.title);
    const tags = details.getByRole("combobox", { name: "Tags" });
    await tags.fill("to reread");
    await tags.press("Enter");
    await expect(details.getByRole("button", { name: "Remove to reread" })).toBeVisible();
    await closeDetails(second);

    await syncNow(second);
    await syncNow(first);
    const onFirst = await openDetails(first, BOOKS.refactoring.title);
    await expect(onFirst.getByRole("button", { name: "Remove to reread" })).toBeVisible();
    await closeDetails(first);
  });

  test("a note deleted on one device stays deleted, though the other edited it afterwards", async () => {
    // The first device writes a note, and both devices have it.
    await openBook(first, BOOKS.refactoring.title);
    await expect(bookPage(first).getByRole("heading", { name: /^Chapter 3\s*Bad Smells in Code$/ })).toBeInViewport({
      timeout: 20_000,
    });
    await byline(first).selectText({ text: "Martin Fowler" });
    await first.getByRole("button", { name: "Add a note" }).click();
    const note = first
      .getByRole("group", { name: "Notes on this passage" })
      .getByRole("textbox", { name: "Your note" });
    await note.fill("Written on the first device.");
    await note.press("ControlOrMeta+Enter");
    await expect(first.getByRole("group", { name: "Notes on this passage" })).toHaveCount(0);
    await syncNow(first);
    await syncNow(second);
    await goTo(second, "Notes");
    await expect(
      allMarks(second).getByRole("button", { name: /^“Martin Fowler” Written on the first device\. / }),
    ).toBeVisible();
    await goTo(second, "Library");

    // Before either syncs again, the first device deletes the note and the
    // second, later, edits it.
    await clickWords(byline(first), "Martin Fowler");
    const onFirst = first.getByRole("group", { name: "Notes on this passage" });
    await onFirst.getByRole("button", { name: "Delete note" }).click();
    await expect(onFirst.getByRole("button", { name: "Delete note" })).toHaveCount(0);
    await first.keyboard.press("Escape");
    await backToShelf(first);

    await openBook(second, BOOKS.refactoring.title);
    await goToChapter3(second);
    await clickWords(byline(second), "Martin Fowler");
    const onSecond = second.getByRole("group", { name: "Notes on this passage" });
    await onSecond.getByRole("button", { name: "Edit note" }).click();
    const edit = onSecond.getByRole("textbox", { name: "Your note" });
    await edit.fill("Edited on the second device.");
    await edit.press("ControlOrMeta+Enter");
    await expect(onSecond).toHaveCount(0);
    await backToShelf(second);

    await syncNow(first);
    await syncNow(second);
    await syncNow(first);
    for (const app of [first, second]) {
      await goTo(app, "Notes");
      await expect(allMarks(app).getByRole("button", { name: /^“Kent Beck”/ })).toBeVisible();
      await expect(allMarks(app).getByRole("button", { name: /^“Martin Fowler”/ })).toHaveCount(0);
      await goTo(app, "Library");
    }
  });

  test("saved questions written on both devices before they sync are kept on both, and one deleted goes from both", async () => {
    const onFirst = "What would the author say today?";
    const onSecond = "Say this again in plain words.";
    await saveQuestion(first, onFirst);
    await saveQuestion(second, onSecond);
    await syncNow(first);
    await syncNow(second);
    await syncNow(first);
    assert(storedInTheClear(stored(), [onFirst, onSecond])).toEqual([]);
    for (const app of [first, second]) {
      const settings = await openSettingsPage(app, "AI", "Saved questions");
      for (const question of [onFirst, onSecond])
        await expect(settings.getByRole("button", { name: question })).toBeVisible();
      await closeSettings(app);
    }

    const settings = await openSettingsPage(second, "AI", "Saved questions");
    await settings.getByRole("button", { name: onFirst }).click();
    await settings.getByRole("button", { name: "Delete", exact: true }).click();
    await settings.getByRole("group", { name: "Delete" }).getByRole("button", { name: "Delete", exact: true }).click();
    await expect(settings.getByRole("button", { name: onFirst })).toHaveCount(0);
    await closeSettings(second);
    await syncNow(second);
    await syncNow(first);
    const list = await openSettingsPage(first, "AI", "Saved questions");
    await expect(list.getByRole("button", { name: onSecond })).toBeVisible();
    await expect(list.getByRole("button", { name: onFirst })).toHaveCount(0);
    await closeSettings(first);
  });

  test("a sync that runs for a while shows in the header until it is over, and leads to the plugin's page", async () => {
    await expect(syncIndicator(first)).toHaveCount(0);
    // The server holds every request, so the sync started now keeps running.
    let settings = await openWebdavSettings(first);
    const release = dav.hold();
    const detail = first.getByRole("dialog").filter({ has: first.getByRole("button", { name: "Sync settings" }) });
    try {
      await syncButton(settings).click();
      await closeSettings(first);
      await expect(syncIndicator(first)).toBeVisible({ timeout: 10_000 });
      await syncIndicator(first).click();
      await expect(detail).toBeVisible();
    } finally {
      release();
    }

    // The open detail stays through the end of the sync, then leads to the
    // page where this transport's sync lives.
    await expect(detail.getByText(/^Last synced /)).toBeVisible({ timeout: 30_000 });
    await detail.getByRole("button", { name: "Sync settings" }).click();
    settings = first.getByRole("dialog", { name: "Settings" });
    await expect(settings.getByRole("heading", { name: "WebDAV Sync", level: 1 })).toBeVisible();
    await expect(syncStatus(settings)).toHaveText(SYNCED, { timeout: 30_000 });
    await closeSettings(first);
    await expect(syncIndicator(first)).toHaveCount(0);
  });

  test("a sync while the server is down says so, and the next sync catches up", async () => {
    await first.getByRole("button", { name: `Star ${BOOKS.refactoring.title}`, exact: true }).click();
    dav.unavailable = true;
    const settings = await openWebdavSettings(first);
    await syncButton(settings).click();
    await expect(syncStatus(settings)).toHaveText(
      // WebDAV syncs only when asked: the advice is to ask again, not to wait.
      "The sync server is temporarily unavailable. Press Sync now to try again. Reading and notes work as usual.",
      { timeout: 30_000 },
    );
    await closeSettings(first);

    dav.unavailable = false;
    await syncNow(first);
    await syncNow(second);
    await expect(second.getByRole("button", { name: `Unstar ${BOOKS.refactoring.title}`, exact: true })).toBeVisible();
  });

  test("a password changed on the server is refused until each device's plugin has the new one", async () => {
    dav.changePassword(NEW_PASSWORD);
    for (const app of [first, second]) {
      const settings = await openWebdavSettings(app);
      await syncButton(settings).click();
      await expect(syncStatus(settings)).toHaveText(
        "The sync server didn’t accept the username or password. Check them in the plugin’s settings.",
        { timeout: 30_000 },
      );
      // The field stores the password when it loses focus.
      const password = settings.getByRole("form").getByRole("textbox", { name: "Password" });
      await password.fill(NEW_PASSWORD);
      await password.press("Tab");
      await closeSettings(app);
      await syncNow(app);
    }
  });

  test("when both devices rename the book before syncing, the later name wins on both, whichever syncs first", async () => {
    const earlier = "Refactoring, as renamed first";
    const later = "Refactoring, as renamed afterwards";
    await renameBook(first, BOOKS.refactoring.title, earlier);
    await renameBook(second, BOOKS.refactoring.title, later);

    // The later rename reaches the server first; the earlier one follows.
    await syncNow(second);
    await syncNow(first);
    await syncNow(second);
    for (const app of [first, second]) {
      await expect(coverOf(app, later)).toBeVisible();
      await expect(coverOf(app, earlier)).toHaveCount(0);
    }
  });

  test("the Account page leads to the plugin that syncs, and there the device stops syncing", async () => {
    let settings = await openSettings(first, "Account");
    await expect(settings.getByText("Syncing through WebDAV")).toBeVisible();
    await settings.getByRole("button", { name: "Open plugin settings" }).click();
    await expect(settings.getByRole("heading", { name: "WebDAV Sync", level: 1 })).toBeVisible();

    const confirm = first.getByRole("dialog", { name: "Disconnect sync?" });
    await settings.getByRole("button", { name: "Disconnect", exact: true }).click();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(syncButton(settings)).toBeVisible();
    await settings.getByRole("button", { name: "Disconnect", exact: true }).click();
    await confirm.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(settings.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
    await expect(syncButton(settings)).toHaveCount(0);
    await closeSettings(first);

    settings = await openSettings(first, "Account");
    await expect(settings.getByRole("button", { name: "Connect account" })).toBeVisible();
    await closeSettings(first);
    await expect(first.getByRole("button", { name: /^Refactoring, as renamed afterwards cover$/ })).toBeVisible();
  });

  test("with the plugin turned off, the device disconnects on the Account page", async () => {
    let settings = await openSettings(second, "Plugins");
    await settings.getByRole("switch", { name: "Enable WebDAV Sync" }).click();
    await expect(settings.getByRole("switch", { name: "Enable WebDAV Sync" })).not.toBeChecked();
    await closeSettings(second);

    settings = await openSettings(second, "Account");
    await expect(settings.getByText("Syncing through a plugin")).toBeVisible();
    await settings.getByRole("button", { name: "Disconnect", exact: true }).click();
    const confirm = second.getByRole("dialog", { name: "Disconnect sync?" });
    await confirm.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(settings.getByRole("button", { name: "Connect account" })).toBeVisible();
    await closeSettings(second);
  });
});
