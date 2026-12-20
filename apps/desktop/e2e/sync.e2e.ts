import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { readFileSync } from "node:fs";
import { type App, expect, type LaunchedApp, type Locator } from "@ahpx/understudy";
import { FakeWebdav } from "./fake-webdav";
import { launchReadAware } from "./readaware";
import { storedInTheClear, SYNCED, syncIndicator, syncNow as syncThrough, syncStatus } from "./sync";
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
} from "./ui";

const USERNAME = "reader";
const PASSWORD = "app-password";
/** The password after the reader changes it on the server. */
const NEW_PASSWORD = "new-app-password";
const PASSPHRASE = "correct horse battery staple";

/** Opens the WebDAV Sync plugin's page in Settings, where it is set up and synced. */
async function openWebdavSettings(app: App): Promise<Locator> {
  const settings = await openSettings(app, "Plugins");
  await settings.getByRole("button", { name: /^WebDAV Sync/ }).click();
  await expect(settings.getByRole("heading", { name: "WebDAV Sync", level: 1 })).toBeVisible();
  return settings;
}

/** Syncs through WebDAV until nothing waits to send; it syncs only when asked to. */
const syncNow = (app: App) => syncThrough(app, openWebdavSettings);

/**
 * Points the WebDAV Sync plugin at the server and connects through it, the
 * way a reader does: plugin settings, then Connect and the passphrase. The
 * device that sets the passphrase puts its recovery kit off for later.
 */
async function connectWebdav(app: App, dav: FakeWebdav, remote: "fresh" | "existing"): Promise<void> {
  const settings = await openWebdavSettings(app);
  const form = settings.getByRole("form");
  await form.getByRole("textbox", { name: "Server URL" }).fill(dav.url);
  await form.getByRole("textbox", { name: "Username" }).fill(USERNAME);
  // The field stores the password when it loses focus, which the click on
  // Connect makes it do; the connection must wait for that save.
  await form.getByRole("textbox", { name: "Password" }).fill(PASSWORD);
  await settings.getByRole("button", { name: "Connect", exact: true }).click();
  const connect = app.getByRole("dialog", { name: "Connect WebDAV" });
  await expect(connect).toContainText(
    remote === "fresh"
      ? "This server holds no synced data yet — this device will set its encryption passphrase."
      : "This server already holds encrypted data. Enter the same passphrase that created it.",
  );
  const passphrase = connect.getByRole("textbox", { name: "Encryption passphrase" });
  if (remote === "existing") {
    await passphrase.fill("not the passphrase");
    await connect.getByRole("button", { name: "Connect" }).click();
    await expect(connect).toContainText("That passphrase doesn't match this server's data.");
  }
  await passphrase.fill(PASSPHRASE);
  await connect.getByRole("button", { name: "Connect" }).click();
  if (remote === "fresh") {
    // The device that chose the passphrase is offered its recovery kit.
    await expect(connect.getByRole("heading", { name: "Save your recovery kit" })).toBeVisible({ timeout: 30_000 });
    await connect.getByRole("button", { name: "Later", exact: true }).click();
  }
  await expect(connect).toHaveCount(0, { timeout: 30_000 });
  await expect(settings.getByText(`WebDAV · ${USERNAME}@${new URL(dav.url).host}/dav/ReadAware`)).toBeVisible();
  await expect(syncStatus(app, settings)).toHaveText(SYNCED, { timeout: 30_000 });
  await closeSettings(app);
}

/** Renames a book in its details. */
async function renameBook(app: App, from: string, to: string): Promise<void> {
  const details = await openDetails(app, from);
  await details.getByRole("button", { name: "Edit" }).click();
  await details.getByRole("textbox", { name: "Title", exact: true }).fill(to);
  await details.getByRole("button", { name: "Save" }).click();
  await expect(details.getByRole("heading", { name: to })).toBeVisible();
  await closeDetails(app);
}

/** Selects a passage of chapter 3's byline, which opens what the reader has marked there. */
async function selectInByline(app: App, text: string): Promise<void> {
  await bookPage(app).getByText("by Kent Beck and Martin Fowler").selectText({ text });
}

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
    [first, second] = await Promise.all([launchReadAware({ library: [BOOKS.refactoring.file] }), launchReadAware()]);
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
    await bookPage(first).getByText("by Kent Beck and Martin Fowler").selectText({ text: "Kent Beck" });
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
    await selectInByline(first, "Martin Fowler");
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
    await selectInByline(first, "Martin Fowler");
    const onFirst = first.getByRole("group", { name: "Notes on this passage" });
    await onFirst.getByRole("button", { name: "Delete note" }).click();
    await expect(onFirst.getByRole("button", { name: "Delete note" })).toHaveCount(0);
    await first.keyboard.press("Escape");
    await backToShelf(first);

    await openBook(second, BOOKS.refactoring.title);
    await goToChapter3(second);
    await selectInByline(second, "Martin Fowler");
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

  test("a sync that runs for a while shows in the header until it is over, and leads to the plugin's page", async () => {
    await expect(syncIndicator(first)).toHaveCount(0);
    // The server holds every request, so the sync started now keeps running.
    let settings = await openWebdavSettings(first);
    const release = dav.hold();
    const detail = first.getByRole("dialog").filter({ has: first.getByRole("button", { name: "Sync settings" }) });
    try {
      await settings.getByRole("button", { name: "Sync now" }).click();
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
    await expect(syncStatus(first, settings)).toHaveText(SYNCED, { timeout: 30_000 });
    await closeSettings(first);
    await expect(syncIndicator(first)).toHaveCount(0);
  });

  test("a sync while the server is down says so, and the next sync catches up", async () => {
    await first.getByRole("button", { name: `Star ${BOOKS.refactoring.title}`, exact: true }).click();
    dav.unavailable = true;
    const settings = await openWebdavSettings(first);
    await settings.getByRole("button", { name: "Sync now" }).click();
    await expect(syncStatus(first, settings)).toHaveText(
      // WebDAV syncs only when asked: the advice is to ask again, not to wait.
      "The sync server is temporarily unavailable. Press Sync now to try again.",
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
      await settings.getByRole("button", { name: "Sync now" }).click();
      await expect(syncStatus(app, settings)).toHaveText(
        "The sync server didn't accept the username or password. Check them in the plugin's settings.",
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
});
