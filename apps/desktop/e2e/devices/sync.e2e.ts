/**
 * A desktop, an iPhone and an Android phone on one ReadAware account, synced
 * through a relay running on this computer: what a reader who moves between
 * them sees, including a phone put away, locked, taken offline or closed in
 * the middle of it. Nothing here presses Sync now: every change has to arrive
 * by itself, as it does for a reader.
 */
import { afterAll, afterEach, beforeAll, describe, expect as assert } from "bun:test";
import { type App, type DeviceApp, expect, type LaunchedApp, test } from "@ahpx/understudy";
import { LocalRelay } from "../local-relay";
import {
  ANDROID_RELAY_ORIGIN,
  bringAndroidAppBack,
  bringIosAppBack,
  IOS_RELAY_ORIGIN,
  launchReadAwareOnAndroid,
  launchReadAwareOnIos,
  lockAndroidScreen,
  sendAndroidAppHome,
  sendIosAppHome,
  setAndroidAirplaneMode,
  unlockAndroidScreen,
} from "../mobile";
import { launchReadAware } from "../readaware";
import { connectRelayAccount, type RelaySettings } from "../sync";
import {
  BOOKS,
  BY_NOW,
  backToShelf,
  bookPage,
  CHAPTER_1,
  CHAPTER_1_HEADING,
  CHAPTER_3_HEADING,
  coverOf,
  DILEMMA,
  FIRST_EDITION,
  goTo,
  goToChapter3,
  highlight,
  highlightListed,
  leaveReader,
  openBook,
  openPhoneSettings,
  openReaderPanel,
  openSettings,
  starRepeatedly,
  starred,
} from "../ui";

const onDesktop: RelaySettings = {
  account: (app) => openSettings(app, "Account"),
  sync: (app) => openSettings(app, "Data & Sync"),
};
const onPhone: RelaySettings = {
  account: (app) => openPhoneSettings(app, "Account"),
  sync: (app) => openPhoneSettings(app, "Data & Sync"),
};

/** How long a change may take to reach another device by itself. */
const ARRIVES = 90_000;

/**
 * Waits until Refactoring opens at the chapter whose heading is `heading`:
 * the position arrives by itself, and until it has, the book opens where this
 * device last had it, so it is opened again until it opens there.
 */
async function opensAt(app: App, heading: RegExp): Promise<void> {
  await expect(async () => {
    await openBook(app, BOOKS.refactoring.title);
    try {
      await expect(bookPage(app).getByRole("heading", { name: heading })).toBeInViewport({ timeout: 10_000 });
    } finally {
      await backToShelf(app);
    }
  }).toPass({ timeout: ARRIVES });
}

/** Waits until the Notes section lists the highlight that begins with `text`, and goes back to the shelf. */
async function noteArrives(app: App, text: string): Promise<void> {
  await goTo(app, "Notes");
  await expect(highlightListed(app, text)).toBeVisible({ timeout: ARRIVES });
  await goTo(app, "Library");
}

describe("a desktop, an iPhone and an Android phone on one account", () => {
  let relay: LocalRelay;
  let desktop: LaunchedApp;
  let iphone: DeviceApp;
  let android: DeviceApp;
  const devices = (): App[] => [desktop, iphone, android];

  beforeAll(async () => {
    relay = await LocalRelay.start();
    // The phones one after another: each install waits on its own device.
    desktop = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file] });
    iphone = await launchReadAwareOnIos({ relay: IOS_RELAY_ORIGIN });
    android = await launchReadAwareOnAndroid({ relay: ANDROID_RELAY_ORIGIN });
  });
  afterAll(async () => {
    await setAndroidAirplaneMode(false).catch(() => {
      // The emulator may be gone already when setup failed; nothing to restore then.
    });
    await Promise.all([desktop?.close(), iphone?.close(), android?.close()]);
    await relay?.stop();
  });
  // Each scenario starts from the shelf, so one that fails in a book does not
  // take the following ones down with it.
  afterEach(async () => {
    await Promise.all(devices().map((app) => leaveReader(app)));
  });

  test("both phones sign in to the desktop's account and receive its shelf and books", async () => {
    await connectRelayAccount(desktop, "new", onDesktop);
    await connectRelayAccount(iphone, "existing", onPhone);
    await connectRelayAccount(android, "existing", onPhone);
    for (const phone of [iphone, android]) {
      await expect(coverOf(phone, BOOKS.refactoring.title)).toBeVisible({ timeout: 30_000 });
      await expect(coverOf(phone, BOOKS.berger.title)).toBeVisible();
      // The book's file comes down from the relay when it is first opened.
      await openBook(phone, BOOKS.refactoring.title);
      await goToChapter3(phone);
      await backToShelf(phone);
    }
  });

  test("a book opens on every device where the reader last left it, on whichever device that was", async () => {
    // The phones last read chapter 3: the desktop, which never opened the
    // book, opens it there.
    await opensAt(desktop, CHAPTER_3_HEADING);
    // Back to chapter 1 on the desktop; both phones follow.
    await openBook(desktop, BOOKS.refactoring.title);
    const contents = await openReaderPanel(desktop, "Table of contents");
    await contents.getByRole("button", { name: CHAPTER_1, exact: true }).click();
    await expect(bookPage(desktop).getByRole("heading", { name: CHAPTER_1_HEADING })).toBeInViewport();
    await backToShelf(desktop);
    await opensAt(iphone, CHAPTER_1_HEADING);
    await opensAt(android, CHAPTER_1_HEADING);
    // And forward again on a phone.
    await openBook(android, BOOKS.refactoring.title);
    await goToChapter3(android);
    await backToShelf(android);
    await opensAt(desktop, CHAPTER_3_HEADING);
    await opensAt(iphone, CHAPTER_3_HEADING);
  });

  test("a book open on both phones is offered the place read later on the desktop, and moves only when asked", async () => {
    // Both phones have the book open at chapter 3, where they last read it.
    for (const phone of [iphone, android]) {
      await openBook(phone, BOOKS.refactoring.title);
      await expect(bookPage(phone).getByRole("heading", { name: CHAPTER_3_HEADING })).toBeInViewport({
        timeout: 20_000,
      });
    }
    // Meanwhile the reader turns back to chapter 1 on the desktop.
    await openBook(desktop, BOOKS.refactoring.title);
    const contents = await openReaderPanel(desktop, "Table of contents");
    await contents.getByRole("button", { name: CHAPTER_1, exact: true }).click();
    await expect(bookPage(desktop).getByRole("heading", { name: CHAPTER_1_HEADING })).toBeInViewport();
    await backToShelf(desktop);

    // Each phone offers that place, by the section the desktop's page was at
    // (its first page of chapter 1 also begins "The Starting Point", as the
    // reader's own header says), and stays where it is until asked.
    const offers = [iphone, android].map((phone) =>
      phone.getByRole("group", { name: "Reading position from another device" }),
    );
    for (const [index, phone] of [iphone, android].entries()) {
      await expect(offers[index]).toBeVisible({ timeout: ARRIVES });
      await expect(offers[index]).toContainText("Another device left off in The Starting Point");
      await expect(bookPage(phone).getByRole("heading", { name: CHAPTER_3_HEADING })).toBeInViewport();
    }
    // The iPhone goes there; the Android phone stays.
    await offers[0].getByRole("button", { name: "Go there", exact: true }).click();
    await expect(offers[0]).toHaveCount(0);
    await expect(bookPage(iphone).getByRole("heading", { name: CHAPTER_1_HEADING })).toBeInViewport({
      timeout: 20_000,
    });
    await offers[1].getByRole("button", { name: "Stay here" }).click();
    await expect(offers[1]).toHaveCount(0);
    await expect(bookPage(android).getByRole("heading", { name: CHAPTER_3_HEADING })).toBeInViewport();
  });

  test("highlights made on all three devices at once reach every device", async () => {
    await Promise.all([
      highlight(desktop, BY_NOW, "good idea"),
      highlight(iphone, DILEMMA, "hierarchy"),
      highlight(android, FIRST_EDITION, "Kent Beck"),
    ]);
    for (const app of devices()) {
      for (const text of ["good idea", "hierarchy", "Kent Beck"]) await noteArrives(app, text);
    }
  });

  test("a change made just before the phone is put away or locked still reaches the others", async () => {
    await highlight(iphone, DILEMMA, "consultants");
    await sendIosAppHome();
    try {
      await noteArrives(desktop, "consultants");
    } finally {
      await bringIosAppBack();
    }
    await highlight(android, BY_NOW, "how refactoring works");
    await lockAndroidScreen();
    try {
      await noteArrives(desktop, "how refactoring works");
    } finally {
      await unlockAndroidScreen();
    }
    await noteArrives(android, "consultants");
    await noteArrives(iphone, "how refactoring works");
  });

  test("phones put away while the desktop writes a long session catch up when they come back", async () => {
    await sendIosAppHome();
    await sendAndroidAppHome();
    try {
      // A long reading session's worth of changes, then one to look for.
      await starRepeatedly(desktop, 1001);
      await highlight(desktop, DILEMMA, "simple matters");
    } finally {
      await bringIosAppBack();
      await bringAndroidAppBack();
    }
    for (const phone of [iphone, android]) {
      await noteArrives(phone, "simple matters");
      await expect(async () => assert(await starred(phone)).toBe(true)).toPass({ timeout: ARRIVES });
    }
  });

  test("changes made while a phone is in airplane mode meet the desktop's once it is back online", async () => {
    await setAndroidAirplaneMode(true);
    try {
      await highlight(android, FIRST_EDITION, "mulling over this issue");
      await highlight(desktop, BY_NOW, "operate the mechanics");
    } finally {
      await setAndroidAirplaneMode(false);
    }
    await noteArrives(desktop, "mulling over this issue");
    await noteArrives(android, "operate the mechanics");
    await noteArrives(iphone, "mulling over this issue");
  });

  test("a phone closed with a change it could not send yet sends it once it is opened again and online", async () => {
    // Android: offline, a change, the app closed and opened again, then online.
    await setAndroidAirplaneMode(true);
    try {
      await highlight(android, DILEMMA, "cut-and-dried");
      android = await android.restart();
    } finally {
      await setAndroidAirplaneMode(false);
    }
    await noteArrives(desktop, "cut-and-dried");

    // iPhone: the relay unreachable instead (a simulator has no airplane mode).
    await relay.halt();
    try {
      await highlight(iphone, DILEMMA, "something a bit more solid");
      iphone = await iphone.restart();
    } finally {
      await relay.resume();
    }
    await noteArrives(desktop, "something a bit more solid");
    await noteArrives(android, "something a bit more solid");
  });

  test("a book removed on the desktop leaves both phones", async () => {
    await desktop.getByRole("button", { name: /^Remove 如何用提问解决问题/ }).click();
    const confirm = desktop.getByRole("dialog", { name: "Remove book?" });
    await confirm.getByRole("button", { name: "Remove book", exact: true }).click();
    await expect(coverOf(desktop, BOOKS.berger.title)).toHaveCount(0);
    for (const phone of [iphone, android]) {
      await expect(coverOf(phone, BOOKS.berger.title)).toHaveCount(0, { timeout: ARRIVES });
      await expect(coverOf(phone, BOOKS.refactoring.title)).toBeVisible();
    }
  });
});
