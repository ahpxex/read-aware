import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { statSync } from "node:fs";
import { type App, expect, type LaunchedApp } from "@ahpx/understudy";
import { LocalRelay } from "./local-relay";
import { launchReadAware } from "./readaware";
import { storedInTheClear, SYNCED, syncNow, syncStatus } from "./sync";
import {
  BOOKS,
  backToShelf,
  bookPage,
  closeSettings,
  coverOf,
  goTo,
  goToChapter3,
  openBook,
  openReaderPanel,
  openSettings,
} from "./ui";

const EMAIL = "reader@example.com";
const PASSPHRASE = "correct horse battery staple";

/** Chapter 1's entry in the table of contents, and its heading on the page. */
const CHAPTER_1 = "Chapter 1 Refactoring: A First Example";
const CHAPTER_1_HEADING = /^Chapter 1\s*Refactoring: A First Example$/;
const CHAPTER_3_HEADING = /^Chapter 3\s*Bad Smells in Code$/;

const dataAndSync = (app: App) => openSettings(app, "Data & Sync");

/**
 * Signs in to the account by email and connects, the way a reader does:
 * Connect account, the sign-in link (the local relay hands its token back,
 * and the dialog fills it in), a look at which account it opened, then the
 * passphrase. The first device of an account sets the passphrase; a later
 * one must enter the same.
 */
async function connectAccount(app: App, account: "new" | "existing"): Promise<void> {
  const settings = await dataAndSync(app);
  await settings.getByRole("button", { name: "Connect account" }).click();
  const connect = app.getByRole("dialog", { name: "Connect account" });
  await connect.getByRole("textbox", { name: "Email" }).fill(EMAIL);
  await connect.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(connect.getByRole("textbox", { name: "Sign-in link or token" })).toHaveValue(/^\S{20,}$/);
  await connect.getByRole("button", { name: "Continue" }).click();

  await expect(connect.getByText(EMAIL, { exact: true })).toBeVisible();
  const fresh = connect.getByText(/^This account has no encryption passphrase yet/);
  if (account === "new") await expect(fresh).toBeVisible();
  else await expect(fresh).toHaveCount(0);
  await connect.getByRole("button", { name: "Continue" }).click();

  const passphrase = connect.getByLabel("Encryption passphrase");
  const submit = connect.getByRole("button", { name: "Connect", exact: true });
  if (account === "new") {
    await passphrase.fill("short");
    await submit.click();
    await expect(connect.getByText("Use at least 8 characters.")).toBeVisible();
  } else {
    await passphrase.fill("not the passphrase");
    await submit.click();
    await expect(connect.getByText("That passphrase doesn't match this account.")).toBeVisible();
  }
  await passphrase.fill(PASSPHRASE);
  await submit.click();
  await expect(connect).toHaveCount(0, { timeout: 30_000 });
  // The first sync starts by itself.
  await expect(syncStatus(app, settings)).toHaveText(SYNCED, { timeout: 30_000 });
  await closeSettings(app);
}

describe("two devices syncing through a ReadAware account", () => {
  let relay: LocalRelay;
  let first: LaunchedApp;
  let second: LaunchedApp;

  beforeAll(async () => {
    relay = await LocalRelay.start();
    [first, second] = await Promise.all([
      launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file] }),
      launchReadAware(),
    ]);
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
    await relay?.stop();
  });

  test("the first device signs in by email, sets the passphrase and uploads the shelf by itself", async () => {
    await connectAccount(first, "new");
    const settings = await dataAndSync(first);
    // Every book's file reached the relay: no per-book backlog is listed.
    await expect(settings.getByText("Book files", { exact: true })).toHaveCount(0);
    await closeSettings(first);
    // The relay holds both books, encrypted: neither their metadata nor their
    // files appear in the clear.
    const stored = [...relay.storedFiles().values()].reduce((total, bytes) => total + bytes.byteLength, 0);
    assert(stored).toBeGreaterThan(statSync(BOOKS.refactoring.file).size + statSync(BOOKS.berger.file).size);
    assert(
      storedInTheClear(relay.storedFiles(), [
        "Martin Fowler",
        "Refactoring: Improving",
        "沃伦·贝格尔",
        "application/epub+zip",
      ]),
    ).toEqual([]);
  });

  test("a second device signs in to the account, is refused a wrong passphrase, and receives the shelf", async () => {
    await expect(second.getByText("Import your first book")).toBeVisible();
    await connectAccount(second, "existing");
    await expect(coverOf(second, BOOKS.refactoring.title)).toBeVisible({ timeout: 30_000 });
    await expect(coverOf(second, BOOKS.berger.title)).toBeVisible();
    // The book's file comes down from the relay when it opens.
    await openBook(second, BOOKS.refactoring.title);
    await backToShelf(second);
  });

  test("a highlight made on one device shows on the other without pressing anything", async () => {
    await goTo(first, "Notes");
    await openBook(second, BOOKS.refactoring.title);
    await goToChapter3(second);
    await bookPage(second).getByText("by Kent Beck and Martin Fowler").selectText({ text: "Kent Beck" });
    await second.getByRole("button", { name: "Highlight", exact: true }).click();
    await backToShelf(second);

    // The second device sends the change shortly after it is made, and the
    // relay tells the first device, which fetches it.
    await expect(
      first.getByRole("region", { name: "All books" }).getByRole("button", { name: /^“Kent Beck”/ }),
    ).toBeVisible({ timeout: 30_000 });
    await goTo(first, "Library");
    assert(storedInTheClear(relay.storedFiles(), ["Kent Beck"])).toEqual([]);
  });

  test("the book opens where the reader last stopped on any device, even after going back", async () => {
    // The second device left the book in chapter 3.
    await syncNow(second, dataAndSync);
    await syncNow(first, dataAndSync);
    await openBook(first, BOOKS.refactoring.title);
    await expect(bookPage(first).getByRole("heading", { name: CHAPTER_3_HEADING })).toBeInViewport({ timeout: 20_000 });

    // Going back to chapter 1 on the first device is now the last place read.
    const contents = await openReaderPanel(first, "Table of contents");
    await contents.getByRole("button", { name: CHAPTER_1, exact: true }).click();
    await expect(contents).not.toBeInViewport();
    await expect(bookPage(first).getByRole("heading", { name: CHAPTER_1_HEADING })).toBeInViewport();
    await backToShelf(first);

    await syncNow(first, dataAndSync);
    await syncNow(second, dataAndSync);
    await openBook(second, BOOKS.refactoring.title);
    await expect(bookPage(second).getByRole("heading", { name: CHAPTER_1_HEADING })).toBeInViewport({
      timeout: 20_000,
    });
    await backToShelf(second);
  });

  test("a book removed on one device leaves the other", async () => {
    await first.getByRole("button", { name: /^Remove 如何用提问解决问题/ }).click();
    const confirm = first.getByRole("dialog", { name: "Remove book?" });
    await confirm.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(coverOf(first, BOOKS.berger.title)).toHaveCount(0);

    await expect(coverOf(second, BOOKS.berger.title)).toHaveCount(0, { timeout: 30_000 });
    await expect(coverOf(second, BOOKS.refactoring.title)).toBeVisible();

    // Its file leaves the relay once the removal has synced, and the account
    // is charged for the remaining book alone.
    const both = statSync(BOOKS.refactoring.file).size + statSync(BOOKS.berger.file).size;
    const deadline = Date.now() + 60_000;
    let used = await relay.blobBytesUsed(EMAIL);
    while (used >= both && Date.now() < deadline) {
      await Bun.sleep(1_000);
      used = await relay.blobBytesUsed(EMAIL);
    }
    assert(used).toBeLessThan(both);
    assert(used).toBeGreaterThan(statSync(BOOKS.refactoring.file).size);
  });

  test("a device that disconnects keeps its library", async () => {
    const settings = await dataAndSync(second);
    await settings.getByRole("button", { name: "Disconnect" }).click();
    const confirm = second.getByRole("dialog", { name: "Disconnect sync?" });
    await confirm.getByRole("button", { name: "Disconnect" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(settings.getByRole("button", { name: "Connect account" })).toBeVisible();
    await closeSettings(second);

    await expect(coverOf(second, BOOKS.refactoring.title)).toBeVisible();
    await goTo(second, "Notes");
    await expect(
      second.getByRole("region", { name: "All books" }).getByRole("button", { name: /^“Kent Beck”/ }),
    ).toBeVisible();
    await goTo(second, "Library");
  });
});
