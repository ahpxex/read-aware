import { afterAll, afterEach, beforeAll, describe, expect as assert, test } from "bun:test";
import { statSync } from "node:fs";
import { type App, expect, type LaunchedApp, type Locator } from "@ahpx/understudy";
import { LocalRelay } from "./local-relay";
import { launchReadAware } from "./readaware";
import { storedInTheClear, SYNCED, syncNow, syncStatus } from "./sync";
import {
  BOOKS,
  backToShelf,
  bookPage,
  closeSettings,
  coverOf,
  escapeRegExp,
  goTo,
  goToChapter3,
  leaveReader,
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

/** The library's Notes section lists the highlight that begins with `text`. */
function highlightListed(app: App, text: string): Locator {
  return app
    .getByRole("region", { name: "All books" })
    .getByRole("button", { name: new RegExp(`^“${escapeRegExp(text)}”`) });
}

/**
 * Highlights `text` in the paragraph matching `passage` on the first page of
 * Refactoring's chapter 3, with a note when one is given, and leaves the book.
 */
async function highlight(app: App, passage: RegExp, text: string, note?: string): Promise<void> {
  await goTo(app, "Library");
  await openBook(app, BOOKS.refactoring.title);
  await goToChapter3(app);
  await bookPage(app).getByText(passage).selectText({ text });
  if (note === undefined) {
    await app.getByRole("button", { name: "Highlight", exact: true }).click();
  } else {
    await app.getByRole("button", { name: "Add a note" }).click();
    const editor = app.getByRole("group", { name: "Notes on this passage" });
    await editor.getByRole("textbox", { name: "Your note" }).fill(note);
    await editor.getByRole("textbox", { name: "Your note" }).press("ControlOrMeta+Enter");
    await expect(editor).toHaveCount(0);
  }
  await backToShelf(app);
}

/**
 * Stars and unstars Refactoring `count` times through the domain command, as a
 * long reading session's worth of changes (an odd count leaves it starred).
 */
async function starRepeatedly(app: App, count: number): Promise<void> {
  const books = await app.invoke<Array<{ id: string; title: string }>>("library_load");
  const book = books.find(({ title }) => title === BOOKS.refactoring.title);
  if (!book) throw new Error("Refactoring is not on the shelf");
  await app.evaluate(
    async ({ module, bookId, count }) => {
      type Events = {
        commitDomainEvents(draft: { type: string; payload: Record<string, unknown> }): Promise<unknown>;
      };
      const { commitDomainEvents } = (await import(module)) as Events;
      for (let index = 0; index < count; index++)
        await commitDomainEvents({ type: "book.starred", payload: { bookId, starred: index % 2 === 0 } });
    },
    { module: "/src/platform/domain-events.ts", bookId: book.id, count },
    { timeout: 180_000 },
  );
}

/** Whether Refactoring is starred in the app's store. */
async function starred(app: App): Promise<boolean> {
  const books = await app.invoke<Array<{ title: string; starred?: boolean }>>("library_load");
  return books.find(({ title }) => title === BOOKS.refactoring.title)?.starred === true;
}

/** Paragraphs on the first page of chapter 3, and words in them to highlight. */
const DILEMMA = /^Now comes the dilemma/;
const FIRST_EDITION = /^When I was writing the first edition/;
const BY_NOW = /^By now you have a good idea/;

describe("three devices on one account, apart for a while", () => {
  let relay: LocalRelay;
  let first: LaunchedApp;
  let second: LaunchedApp;
  let third: LaunchedApp;

  beforeAll(async () => {
    relay = await LocalRelay.start();
    [first, second, third] = await Promise.all([
      launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file] }),
      launchReadAware(),
      launchReadAware(),
    ]);
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close(), third?.close()]);
    await relay?.stop();
  });
  // Each scenario starts from the shelf, so one that fails in a book does not
  // take the following ones down with it.
  afterEach(async () => {
    await Promise.all([first, second, third].map((app) => leaveReader(app)));
  });

  test("a third device joins and receives the shelf", async () => {
    await connectAccount(first, "new");
    await connectAccount(second, "existing");
    await connectAccount(third, "existing");
    for (const app of [second, third]) {
      await expect(coverOf(app, BOOKS.refactoring.title)).toBeVisible({ timeout: 30_000 });
      await expect(coverOf(app, BOOKS.berger.title)).toBeVisible();
      // Opening the book brings its file down, so it opens later without the relay.
      await openBook(app, BOOKS.refactoring.title);
      await backToShelf(app);
    }
  });

  test("a device that quit with a change unsent comes back to a long backlog and still sends its change", async () => {
    await relay.halt();
    try {
      // Made while the relay is unreachable, then the app quits: the change
      // has to leave on a later launch.
      await highlight(second, BY_NOW, "mechanics");
      second = await second.restart();
      await starRepeatedly(first, 1001);
    } finally {
      await relay.resume();
    }
    assert(await starred(first)).toBe(true);

    await syncNow(first, dataAndSync);
    await syncNow(second, dataAndSync);
    await syncNow(third, dataAndSync);
    await syncNow(first, dataAndSync);
    for (const app of [second, third])
      await expect(app.getByRole("button", { name: `Unstar ${BOOKS.refactoring.title}`, exact: true })).toBeVisible();
    for (const app of [first, third]) {
      await goTo(app, "Notes");
      await expect(highlightListed(app, "mechanics")).toBeVisible();
      await goTo(app, "Library");
    }
  });

  test("a book left open on one device does not take back the page read further on another", async () => {
    // The first device opens the book at chapter 1 and leaves it open.
    await openBook(first, BOOKS.refactoring.title);
    const contents = await openReaderPanel(first, "Table of contents");
    await contents.getByRole("button", { name: CHAPTER_1, exact: true }).click();
    await expect(contents).not.toBeInViewport();
    await expect(bookPage(first).getByRole("heading", { name: CHAPTER_1_HEADING })).toBeInViewport();

    // Later the reader goes on to chapter 3 on another device.
    await openBook(third, BOOKS.refactoring.title);
    await goToChapter3(third);
    await backToShelf(third);
    await syncNow(third, dataAndSync);

    // The open book lays itself out again (a resize, a font arriving) without
    // the reader turning a page, and only then is closed.
    await first.setViewport({ width: 1100, height: 760 });
    await Bun.sleep(1_000);
    await first.setViewport({ width: 1280, height: 800 });
    await Bun.sleep(1_000);
    await backToShelf(first);
    await syncNow(first, dataAndSync);
    await syncNow(third, dataAndSync);

    for (const app of [third, first]) {
      await openBook(app, BOOKS.refactoring.title);
      await expect(bookPage(app).getByRole("heading", { name: CHAPTER_3_HEADING })).toBeInViewport({
        timeout: 20_000,
      });
      await backToShelf(app);
    }
  });

  test("changes made on two devices while the relay is down meet once it is back, without pressing anything", async () => {
    await relay.halt();
    try {
      // Each device tries, fails, and keeps its change.
      await highlight(first, FIRST_EDITION, "Zurich");
      await highlight(third, DILEMMA, "instance variable");
    } finally {
      await relay.resume();
    }

    await goTo(first, "Notes");
    await goTo(third, "Notes");
    await expect(highlightListed(first, "instance variable")).toBeVisible({ timeout: 60_000 });
    await expect(highlightListed(third, "Zurich")).toBeVisible({ timeout: 60_000 });
    await goTo(first, "Library");
    await goTo(third, "Library");
  });

  test("a note too long for one message does not hold back what is written after it", async () => {
    // About 60 KB of UTF-8, more once encrypted and encoded.
    const note = "读书".repeat(10_000);
    await highlight(first, DILEMMA, "programming aesthetics", note);
    await highlight(first, FIRST_EDITION, "newborn daughter");
    // Both leave by themselves shortly after they are made.
    await goTo(second, "Notes");
    await expect(highlightListed(second, "newborn daughter")).toBeVisible({ timeout: 60_000 });
    await expect(highlightListed(second, "programming aesthetics")).toBeVisible();
    await goTo(second, "Library");
  });
});
