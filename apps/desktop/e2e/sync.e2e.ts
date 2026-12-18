import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { readFileSync } from "node:fs";
import { type App, expect, type LaunchedApp, type Locator } from "understudy";
import { FakeWebdav } from "./fake-webdav";
import { launchReadAware } from "./readaware";
import { BOOKS, backToShelf, bookPage, coverOf, goTo, goToChapter3, openBook } from "./ui";

const USERNAME = "reader";
const PASSWORD = "app-password";
const PASSPHRASE = "correct horse battery staple";

/** A finished sync with nothing left waiting to send. */
const SYNCED = /^Last synced [^·]+ · Syncs only when you press Sync now$/;

/** Opens the WebDAV Sync plugin's page in Settings, where it is set up and synced. */
async function openWebdavSettings(app: App) {
  await app.keyboard.press("ControlOrMeta+,");
  const settings = app.getByRole("dialog", { name: "Settings" });
  await settings
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name: "Plugins" })
    .click();
  await settings.getByRole("button", { name: /^WebDAV Sync/ }).click();
  await expect(settings.getByRole("heading", { name: "WebDAV Sync", level: 1 })).toBeVisible();
  return settings;
}

async function closeSettings(app: App): Promise<void> {
  const settings = app.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Close settings" }).click();
  await expect(settings).toHaveCount(0);
}

/**
 * Points the WebDAV Sync plugin at the server and connects through it, the
 * way a reader does: plugin settings, then Connect and the passphrase.
 */
async function connectWebdav(app: App, dav: FakeWebdav, remote: "fresh" | "existing"): Promise<void> {
  const settings = await openWebdavSettings(app);
  const form = settings.getByRole("form");
  await form.getByRole("textbox", { name: "Server URL" }).fill(dav.url);
  await form.getByRole("textbox", { name: "Username" }).fill(USERNAME);
  const password = form.getByRole("textbox", { name: "Password" });
  await password.fill(PASSWORD);
  // The field stores the password when it loses focus and then offers to
  // clear it; connecting sooner probes with no password (see known issues).
  await password.press("Tab");
  await expect(form.getByRole("button", { name: "Clear" })).toBeVisible();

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
  await expect(connect).toHaveCount(0, { timeout: 30_000 });
  await expect(settings.getByText(`WebDAV · ${USERNAME}@${new URL(dav.url).host}/dav/ReadAware`)).toBeVisible();
  await expect(syncStatus(app, settings)).toHaveText(SYNCED, { timeout: 30_000 });
  await closeSettings(app);
}

/** The description under the sync "Status" row: progress, the last sync, or an error. */
function syncStatus(app: App, settings: Locator): Locator {
  return settings
    .locator("div")
    .filter({ has: app.getByText("Status", { exact: true }) })
    .last()
    .locator("p")
    .nth(1);
}

/**
 * Presses Sync now until a sync finishes with nothing left to send, as a
 * reader does: a change committed while a sync runs (leaving a book records
 * the reading session a moment later) waits for the next press.
 */
async function syncNow(app: App): Promise<void> {
  const settings = await openWebdavSettings(app);
  const button = settings.getByRole("button", { name: "Sync now" });
  await expect(async () => {
    await button.click();
    await expect(button).toBeEnabled({ timeout: 30_000 });
    await expect(syncStatus(app, settings)).toHaveText(SYNCED, { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await closeSettings(app);
}

/** Every stored file that contains one of `needles` as plain text, with the needle found. */
function storedInTheClear(dav: FakeWebdav, needles: string[]): string[] {
  const hits: string[] = [];
  for (const [path, bytes] of dav.files("/ReadAware")) {
    const text = Buffer.from(bytes).toString("latin1");
    for (const needle of needles) if (text.includes(needle)) hits.push(`${path}: ${needle}`);
  }
  return hits;
}

describe("two devices syncing through the reader's own WebDAV server", () => {
  let first: LaunchedApp;
  let second: LaunchedApp;
  const dav = FakeWebdav.start(USERNAME, PASSWORD);

  beforeAll(async () => {
    [first, second] = await Promise.all([launchReadAware({ library: [BOOKS.refactoring.file] }), launchReadAware()]);
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
    await dav.stop();
  });

  test("the first device sets the passphrase and stores only ciphertext on the server", async () => {
    await connectWebdav(first, dav, "fresh");
    const files = dav.files("/ReadAware");
    const paths = [...files.keys()];
    assert(paths.some((path) => path.startsWith("/ReadAware/events/"))).toBe(true);
    assert(paths.some((path) => path.startsWith("/ReadAware/blobs/"))).toBe(true);
    // Neither the book's metadata nor its file appear in the clear.
    assert(storedInTheClear(dav, ["Martin Fowler", "Refactoring: Improving", "application/epub+zip"])).toEqual([]);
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
    assert(storedInTheClear(dav, ["Kent Beck"])).toEqual([]);

    await syncNow(second);
    await goTo(second, "Notes");
    await expect(
      second.getByRole("region", { name: "All books" }).getByRole("button", { name: /^“Kent Beck”/ }),
    ).toBeVisible();
    await goTo(second, "Library");
    await expect(coverOf(second, BOOKS.refactoring.title)).toBeVisible();
  });
});
