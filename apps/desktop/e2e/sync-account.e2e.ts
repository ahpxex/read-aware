import { afterAll, afterEach, beforeAll, describe, expect as assert } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { copiedTexts } from "./clipboard";
import { FaultProxy, type ProxyLane } from "./fault-proxy";
import { LocalRelay } from "./local-relay";
import { launchReadAware } from "./readaware";
import {
  type ConnectRelayOptions,
  ACCOUNT_EMAIL as EMAIL,
  connectRelayAccount,
  RECOVERY_KEY,
  storedInTheClear,
  SYNCED,
  syncButton,
  syncHeading,
  syncIndicator,
  syncNow,
  syncStatus,
} from "./sync";
import {
  BOOKS,
  BY_NOW,
  backToShelf,
  bookPage,
  CHAPTER_1,
  CHAPTER_1_HEADING,
  CHAPTER_3_HEADING,
  closeSettings,
  coverOf,
  DILEMMA,
  FIRST_EDITION,
  goTo,
  goToChapter3,
  highlight,
  highlightListed,
  leaveReader,
  openBook,
  openReaderPanel,
  openSettings,
  starRepeatedly,
  starred,
} from "./ui";

const dataAndSync = (app: App) => openSettings(app, "Data & Sync");
const accountPage = (app: App) => openSettings(app, "Account");

const connectAccount = (app: App, account: "new" | "existing", options?: ConnectRelayOptions) =>
  connectRelayAccount(app, account, { account: accountPage, sync: dataAndSync }, options);

describe("two devices syncing through a ReadAware account", () => {
  let relay: LocalRelay;
  /** The first device's way to the relay, which a test can hold up. */
  let network: ProxyLane;
  let proxy: FaultProxy;
  let first: LaunchedApp;
  let second: LaunchedApp;

  beforeAll(async () => {
    relay = await LocalRelay.start();
    proxy = FaultProxy.start(relay.origin);
    network = proxy.lane("first");
    [first, second] = await Promise.all([
      launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file], relay: network.origin }),
      launchReadAware(),
    ]);
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
    proxy?.stop();
    await relay?.stop();
  });

  test("the first device signs in by email, sets the passphrase and uploads the shelf by itself", async () => {
    await connectAccount(first, "new");
    const settings = await dataAndSync(first);
    // Every book's file reached the relay: none is shown as still to go.
    await expect(syncHeading(settings)).toHaveText("2 books, all synced");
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

  test("a free account's page shows its plan, the space its books take, and what the next plan adds", async () => {
    const settings = await accountPage(first);
    await expect(settings.getByText(EMAIL, { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(settings.getByText("Free plan", { exact: true })).toBeVisible();
    // The two books' files, against the free plan's room.
    await expect(settings.getByText("Book files", { exact: true })).toBeVisible();
    await expect(settings.getByText(/^[\d.,]+\s?[kKMG]?B of [\d.,]+\s?[MG]B$/)).toBeVisible();
    // The next plan up, at its monthly price, with a button that buys exactly it.
    await expect(settings.getByText("Sync plan · $5 a month", { exact: true })).toBeVisible();
    await expect(settings.getByRole("button", { name: "Upgrade to Sync" })).toBeEnabled();
    // Nothing about the account or its plan is left on Data & Sync.
    await closeSettings(first);
    const sync = await dataAndSync(first);
    await expect(sync.getByText("Free plan", { exact: true })).toHaveCount(0);
    await expect(sync.getByRole("button", { name: "Upgrade to Sync" })).toHaveCount(0);
    await expect(sync.getByRole("button", { name: "Sign out", exact: true })).toHaveCount(0);
    await closeSettings(first);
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
    await confirm.getByRole("button", { name: "Remove book", exact: true }).click();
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

  test("a sync that runs for a while shows in the header until it is over, and leads to Data & Sync", async () => {
    // Settled: the header says nothing about sync.
    let settings = await dataAndSync(first);
    const syncNowButton = syncButton(settings);
    await expect(syncNowButton).toBeEnabled({ timeout: 30_000 });
    await expect(syncStatus(settings)).toHaveText(SYNCED, { timeout: 30_000 });
    await closeSettings(first);
    await expect(syncIndicator(first)).toHaveCount(0);

    // The relay stops answering, so the sync that runs now keeps running. Held
    // well under the app's 30-second request deadline. The app may have begun
    // one by itself, which is held as well and leaves no Sync now to press.
    settings = await dataAndSync(first);
    network.inject({}, { kind: "hold", at: "request" }, { times: Number.POSITIVE_INFINITY });
    const detail = first.getByRole("dialog").filter({ has: first.getByRole("button", { name: "Sync settings" }) });
    try {
      await expect(async () => {
        if (await syncNowButton.isVisible()) await syncNowButton.click({ timeout: 1_000 });
        await expect(settings.getByRole("button", { name: "Syncing…" })).toBeVisible({ timeout: 1_000 });
      }).toPass();
      await closeSettings(first);
      await expect(syncIndicator(first)).toBeVisible({ timeout: 10_000 });
      await syncIndicator(first).click();
      await expect(detail).toBeVisible();
    } finally {
      network.clear();
    }

    // The detail the reader opened stays through the end of the sync, and
    // then says when it finished.
    await expect(detail.getByText(/^Last synced /)).toBeVisible({ timeout: 30_000 });
    await detail.getByRole("button", { name: "Sync settings" }).click();
    settings = first.getByRole("dialog", { name: "Settings" });
    await expect(settings.getByRole("heading", { name: "Data & Sync", level: 1 })).toBeVisible();
    await expect(syncStatus(settings)).toHaveText(SYNCED, { timeout: 30_000 });
    await closeSettings(first);
    await expect(syncIndicator(first)).toHaveCount(0);
  });

  test("a device that signs out keeps its library", async () => {
    const settings = await accountPage(second);
    await settings.getByRole("button", { name: "Sign out", exact: true }).click();
    const confirm = second.getByRole("dialog", { name: "Sign out on this device?" });
    await confirm.getByRole("button", { name: "Sign out", exact: true }).click();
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

describe("a recovery kit stands in for a forgotten passphrase", () => {
  let relay: LocalRelay;
  let first: LaunchedApp;
  let second: LaunchedApp;
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-recovery-kit-"));
  const kitFile = join(files, "recovery-kit.txt");
  let recoveryKey = "";

  beforeAll(async () => {
    relay = await LocalRelay.start();
    [first, second] = await Promise.all([launchReadAware({ library: [BOOKS.refactoring.file] }), launchReadAware()]);
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
    await relay?.stop();
    rmSync(files, { recursive: true, force: true });
  });

  test("the device that sets the passphrase saves its recovery kit through the save panel", async () => {
    await connectAccount(first, "new", {
      kit: async (step) => {
        await first.standIns.queue("dialog.save", kitFile);
        await step.getByRole("button", { name: "Save recovery kit…" }).click();
        // A toast for six seconds: looked for now, not once the first sync
        // has finished, which on a slow runner takes longer than that.
        await expect(first.getByRole("status").filter({ hasText: "Recovery kit saved." })).toBeVisible();
      },
    });
    const { request } = await first.standIns.waitForRequest("dialog.save");
    assert(request.defaultPath).toMatch(/^readaware-recovery-kit-\d{4}-\d{2}-\d{2}\.txt$/);

    // A plain-text page a reader can print: the account, the key, and how to use it.
    const kit = readFileSync(kitFile, "utf8");
    assert(kit).toStartWith("ReadAware recovery kit\n");
    assert(kit).toContain(`Account: ${EMAIL}\n`);
    assert(kit).toContain("Use recovery key instead");
    recoveryKey = kit.match(RECOVERY_KEY)?.[0] ?? "";
    assert(kit).toContain(`Recovery key: ${recoveryKey}\n`);
    // The key never reaches the relay, in the clear or otherwise.
    assert(storedInTheClear(relay.storedFiles(), [recoveryKey, recoveryKey.replaceAll("-", "")])).toEqual([]);
  });

  test("another device connects with the recovery key from the kit and receives the library", async () => {
    assert(recoveryKey).toMatch(RECOVERY_KEY);
    await expect(second.getByText("Import your first book")).toBeVisible();
    await connectAccount(second, "existing", { recoveryKey });
    await expect(coverOf(second, BOOKS.refactoring.title)).toBeVisible({ timeout: 30_000 });
    // The book's file comes down and opens: the key unlocked the account's data.
    await openBook(second, BOOKS.refactoring.title);
    await backToShelf(second);
  });

  test("the Account page shows the key when asked, copies it, and saves the kit again", async () => {
    const settings = await accountPage(first);
    await expect(settings.getByText(/^Saved on /)).toBeVisible();
    await expect(settings.getByText(recoveryKey)).toHaveCount(0);
    await settings.getByRole("button", { name: "Show", exact: true }).click();
    await expect(settings.getByText(recoveryKey)).toBeVisible();
    await settings.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(first.getByRole("status").filter({ hasText: "Recovery key copied." })).toBeVisible();
    assert(await copiedTexts(first)).toEqual([recoveryKey]);
    await expect(settings.getByText(/^Recovery key copied on /)).toBeVisible();
    await settings.getByRole("button", { name: "Hide", exact: true }).click();
    await expect(settings.getByText(recoveryKey)).toHaveCount(0);

    const again = join(files, "again.txt");
    await first.standIns.queue("dialog.save", again);
    await settings.getByRole("button", { name: "Save again…" }).click();
    await expect(settings.getByText(/^Saved on /)).toBeVisible();
    assert(readFileSync(again, "utf8")).toContain(`Recovery key: ${recoveryKey}\n`);
    await closeSettings(first);
  });

  test("signing out can be thought better of", async () => {
    const settings = await accountPage(first);
    await settings.getByRole("button", { name: "Sign out", exact: true }).click();
    const confirm = first.getByRole("dialog", { name: "Sign out on this device?" });
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(settings.getByText("Signed in on this device")).toBeVisible();
    await closeSettings(first);
  });

  test("a deleted account is gone from the relay and from every device, whose library stays", async () => {
    const settings = await accountPage(first);
    const ask = settings.getByRole("button", { name: "Delete account…" });
    const confirm = first.getByRole("dialog", { name: "Delete this account?" });
    await ask.click();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(settings.getByText(EMAIL, { exact: true })).toBeVisible();

    await ask.click();
    await confirm.getByRole("button", { name: "Delete account", exact: true }).click();
    await expect(
      first.getByRole("status").filter({ hasText: "Your account and its synced data were deleted." }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(settings.getByRole("button", { name: "Connect account" })).toBeVisible();
    await closeSettings(first);
    await expect(coverOf(first, BOOKS.refactoring.title)).toBeVisible();
    assert(await relay.account(EMAIL)).toBeUndefined();

    // The other device is told that its account is no more, without waiting for its next poll.
    const signedOut = await accountPage(second);
    await expect(signedOut.getByRole("button", { name: "Sign in again" })).toBeVisible({ timeout: 30_000 });
    await closeSettings(second);
    await openBook(second, BOOKS.refactoring.title);
    await backToShelf(second);
  });
});

describe("three devices on one account, apart for a while", () => {
  let relay: LocalRelay;
  let first: LaunchedApp;
  let second: LaunchedApp;
  let third: LaunchedApp;

  beforeAll(async () => {
    relay = await LocalRelay.start();
    // The relay goes away under them.
    const errors = [/sync cycle failed · TypeError: Load failed/];
    [first, second, third] = await Promise.all([
      launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file], errors }),
      launchReadAware({ errors }),
      launchReadAware({ errors }),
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

    // Later the reader goes on to chapter 3 on another device. The book opens
    // there already, where the second device read to before, and only moving
    // records a place: the reader turns to chapter 1 first. Turning before the
    // book has settled at that place would race the reader taking it up.
    await openBook(third, BOOKS.refactoring.title);
    await expect(bookPage(third).getByRole("heading", { name: CHAPTER_3_HEADING })).toBeInViewport();
    const thirdContents = await openReaderPanel(third, "Table of contents");
    await thirdContents.getByRole("button", { name: CHAPTER_1, exact: true }).click();
    await expect(thirdContents).not.toBeInViewport();
    await expect(bookPage(third).getByRole("heading", { name: CHAPTER_1_HEADING })).toBeInViewport();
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

  test("a book left open is offered the later place read on another device, and goes there only when asked", async () => {
    // The first device opens the book at chapter 1 and leaves it open.
    await openBook(first, BOOKS.refactoring.title);
    const contents = await openReaderPanel(first, "Table of contents");
    await contents.getByRole("button", { name: CHAPTER_1, exact: true }).click();
    await expect(contents).not.toBeInViewport();
    await expect(bookPage(first).getByRole("heading", { name: CHAPTER_1_HEADING })).toBeInViewport();

    // Later the reader goes on to chapter 3 on the third device. It may open
    // there already, so it turns to chapter 1 first: only moving records a place.
    await openBook(third, BOOKS.refactoring.title);
    const thirdContents = await openReaderPanel(third, "Table of contents");
    await thirdContents.getByRole("button", { name: CHAPTER_1, exact: true }).click();
    await expect(thirdContents).not.toBeInViewport();
    await goToChapter3(third);
    await backToShelf(third);
    await syncNow(third, dataAndSync);

    // Without Sync now pressed, the open book offers that place, naming its
    // chapter, and stays where the reader is.
    const offer = first.getByRole("group", { name: "Reading position from another device" });
    await expect(offer).toBeVisible({ timeout: 60_000 });
    // It names the last section begun on that page, as the header does: a page
    // that opens the chapter may hold the start of its first section too.
    await expect(offer).toContainText(/Another device left off in (Chapter 3\s*Bad Smells in Code|Mysterious Name)/);
    await expect(bookPage(first).getByRole("heading", { name: CHAPTER_1_HEADING })).toBeInViewport();

    await offer.getByRole("button", { name: "Go there", exact: true }).click();
    await expect(offer).toHaveCount(0);
    await expect(bookPage(first).getByRole("heading", { name: CHAPTER_3_HEADING })).toBeInViewport({
      timeout: 20_000,
    });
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

describe("the devices signed in to an account", () => {
  let relay: LocalRelay;
  let first: LaunchedApp;
  let second: LaunchedApp;

  beforeAll(async () => {
    relay = await LocalRelay.start();
    [first, second] = await Promise.all([launchReadAware({ library: [BOOKS.refactoring.file] }), launchReadAware()]);
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
    await relay?.stop();
  });

  // Both instances run on one computer and so carry the same name: a row is
  // told apart by whether it is the device looking at the list.
  const devicesOn = (settings: Locator) =>
    settings.getByRole("list", { name: "Signed-in devices" }).getByRole("listitem");

  test("each device lists the other, and the one that joins hears how many devices now hold the library", async () => {
    await connectAccount(first, "new");
    await connectAccount(second, "existing", {
      // Said once, in a toast, after the first sync of the device that just
      // connected: looked for from the moment it connects. The first sync has
      // as long as the connect gives it.
      connected: () =>
        expect(second.getByRole("status").filter({ hasText: "Your library is now on 2 devices." })).toBeVisible({
          timeout: 30_000,
        }),
    });

    for (const app of [first, second]) {
      const settings = await accountPage(app);
      const devices = devicesOn(settings);
      await expect(devices).toHaveCount(2);
      await expect(devices.filter({ hasText: "This device" })).toHaveCount(1);
      await expect(devices.filter({ hasNotText: "This device" })).toContainText(/ · Active /);
      // This device signs out from the account's own row, not from the list.
      await expect(devices.filter({ hasText: "This device" }).getByRole("button")).toHaveCount(0);
      await closeSettings(app);
    }
  });

  test("a device signed out from another stops syncing by itself and keeps its library", async () => {
    const settings = await accountPage(first);
    const other = devicesOn(settings).filter({ hasNotText: "This device" });
    await other.getByRole("button", { name: /^Sign out / }).click();
    const confirm = first.getByRole("dialog", { name: /^Sign out .+\?$/ });
    await expect(confirm).toContainText("stops syncing right away");
    await confirm.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(devicesOn(settings)).toHaveCount(1);
    await expect(devicesOn(settings)).toContainText("This device");
    await closeSettings(first);

    // Its live connection closes, and the next request the relay refuses puts
    // it in its signed-out state without anything pressed on it.
    const signedOut = await dataAndSync(second);
    await expect(syncHeading(signedOut)).toHaveText("Sync is paused", { timeout: 30_000 });
    await expect(syncStatus(signedOut)).toHaveText("This device needs to sign in again. Everything here is safe.");
    // Data & Sync points to the Account page, where signing in again is.
    await signedOut.getByRole("button", { name: "Open Account" }).click();
    await expect(signedOut.getByRole("heading", { name: "Account", level: 1 })).toBeVisible();
    await expect(signedOut.getByRole("button", { name: "Sign in again" })).toBeVisible();
    // A device the account no longer honors has no list to show.
    await expect(signedOut.getByRole("list", { name: "Signed-in devices" })).toHaveCount(0);
    await closeSettings(second);
    await expect(coverOf(second, BOOKS.refactoring.title)).toBeVisible();

    // The account goes on syncing on the device that stayed.
    await syncNow(first, dataAndSync);
  });
});
