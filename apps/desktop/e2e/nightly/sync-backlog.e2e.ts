/**
 * A device away while thousands of changes were made, the account's
 * checkpoint, and a device signed out while it was away. The backlog comes
 * down in pages of 500 through a network that fails a page, cuts another and
 * loses the app in the middle of a third; the device that publishes the
 * checkpoint is killed in the middle of it; a device that joins afterwards
 * starts from the checkpoint rather than the whole log.
 */
import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { expect } from "@ahpx/understudy";
import type { Injection, RequestMatch } from "../fault-proxy";
import {
  accountPage,
  bookIds,
  commit,
  type Device,
  dataAndSync,
  expectConverged,
  FaultyRelay,
  libraryState,
} from "../faulty-sync";
import { syncStatus } from "../sync";
import { BOOKS, closeSettings, coverOf } from "../ui";

/** Presses Sync now once, unless a sync is running. */
async function pressSyncNow(device: Device): Promise<void> {
  const settings = await dataAndSync(device.app);
  const button = settings.getByRole("button", { name: "Sync now" });
  if (await button.isVisible()) await button.click();
  await closeSettings(device.app);
}

/** Changes the first device makes while the second is away: an odd count leaves the book starred. */
const BACKLOG = 3001;

const PUBLISH: RequestMatch = { method: "PUT", path: /^\/v1\/snapshots/ };
/** A pull from this seq on (after=N). */
const pullFrom = (digits: RegExp): RequestMatch => ({
  method: "GET",
  path: new RegExp(`^/v1/events\\?after=${digits.source}&`),
});

describe("a device back from a long time away, the account's checkpoint, and a device signed out while away", () => {
  let net: FaultyRelay;
  let first: Device;
  let second: Device;
  let third: Device;
  let refactoring: string;
  let publish: Injection;

  beforeAll(async () => {
    net = await FaultyRelay.start();
    [first, second] = await net.devicesOf(["first", { library: [BOOKS.refactoring.file] }], ["second"]);
    // Only the first device may publish the checkpoint, and its first attempt
    // waits until the test kills it.
    second.lane.inject(PUBLISH, { kind: "status", status: 503 }, { times: Infinity });
    await first.connect("new");
    await second.connect("existing");
    [refactoring] = await bookIds(first.app, BOOKS.refactoring.title);
  });
  afterAll(async () => {
    await net?.stop();
  });

  test("a device away while 3000 changes were made takes them in through a failed page, a cut one and a crash", async () => {
    publish = first.lane.inject(PUBLISH, { kind: "hold", at: "request" });
    second.lane.offline = true;
    await commit(
      first.app,
      ...Array.from({ length: BACKLOG }, (_, index) => ({
        type: "book.starred",
        payload: { bookId: refactoring, starred: index % 2 === 0 },
      })),
    );
    await first.syncNow();

    const failed = second.lane.inject(pullFrom(/[1-9]\d{2}/), { kind: "status", status: 503 });
    const cut = second.lane.inject(pullFrom(/1\d{3}/), { kind: "reset" });
    const held = second.lane.inject(pullFrom(/2\d{3}/), { kind: "hold" });
    second.lane.offline = false;
    // A failed sync waits minutes for the next: the reader presses Sync now
    // again until the backlog is halfway in, where the app is killed.
    await expect(async () => {
      await pressSyncNow(second);
      assert(held.hits).toBeGreaterThan(0);
    }).toPass({ timeout: 120_000 });
    assert(failed.hits).toBe(1);
    assert(cut.hits).toBe(1);
    await second.crashAndRelaunch();
    held.release();

    const state = await expectConverged([first, second], { timeout: 180_000 });
    assert(state.books.find((book) => book.id === refactoring)?.starred).toBe(true);
    // What the backlog brought shows on the shelf, though the sync that
    // brought most of it failed.
    await expect(
      second.app.getByRole("button", { name: `Unstar ${BOOKS.refactoring.title}`, exact: true }),
    ).toBeVisible();
  });

  test("an app killed while publishing the checkpoint publishes it once back, and a device that joins starts from it", async () => {
    // A sync that sends nothing publishes, and waits here until it is killed.
    if (publish.hits === 0) await pressSyncNow(first);
    await publish.waitForHits(1, 60_000);
    await first.crashAndRelaunch();
    publish.release();
    // Back, its first sync publishes again.
    await expect(async () =>
      assert(first.lane.exchanges(PUBLISH).some((exchange) => exchange.status === 200)).toBe(true),
    ).toPass({ timeout: 60_000 });

    third = await net.device("third");
    await third.connect("existing");
    // It restored the checkpoint, then pulled only what followed it.
    assert(third.lane.exchanges({ method: "GET", path: /^\/v1\/blobs\/snapshot%3A/ }).length).toBeGreaterThan(0);
    const pulls = third.lane.exchanges({ method: "GET", path: /^\/v1\/events\?after=/ });
    assert(Number(/after=(\d+)/.exec(pulls[0]?.path ?? "")?.[1])).toBeGreaterThan(BACKLOG);
    const state = await expectConverged([first, second, third]);
    assert(state.books.find((book) => book.id === refactoring)?.starred).toBe(true);
    await expect(coverOf(third.app, BOOKS.refactoring.title)).toBeVisible();
  });

  test("devices signed out by another, one of them while it was away, keep what they changed and stop syncing", async () => {
    // Away, the reader unstars the book on the third device.
    third.lane.offline = true;
    await third.app.getByRole("button", { name: `Unstar ${BOOKS.refactoring.title}`, exact: true }).click();
    await expect(third.app.getByRole("button", { name: `Star ${BOOKS.refactoring.title}`, exact: true })).toBeVisible();

    // From the first device, the reader signs out every other device.
    const settings = await accountPage(first.app);
    const devices = settings.getByRole("list", { name: "Signed-in devices" }).getByRole("listitem");
    await expect(devices).toHaveCount(3);
    for (const remaining of [2, 1]) {
      await devices
        .filter({ hasNotText: "This device" })
        .first()
        .getByRole("button", { name: /^Sign out / })
        .click();
      await first.app
        .getByRole("dialog", { name: /^Sign out .+\?$/ })
        .getByRole("button", { name: "Sign out", exact: true })
        .click();
      await expect(devices).toHaveCount(remaining);
    }
    await closeSettings(first.app);

    third.lane.offline = false;
    const sync = await dataAndSync(third.app);
    const syncNow = sync.getByRole("button", { name: "Sync now" });
    await expect(async () => {
      // Back online it may sync by itself first; signed out, it offers no Sync now any more.
      if (await syncNow.isVisible()) await syncNow.click({ timeout: 1_000 });
      await expect(syncStatus(third.app, sync)).toHaveText(
        "Paused — this device needs to sign in again. Everything here is safe.",
        { timeout: 3_000 },
      );
    }).toPass({ timeout: 30_000 });
    await closeSettings(third.app);
    // Its change stays on it, and never reaches the device that stayed.
    await expect(third.app.getByRole("button", { name: `Star ${BOOKS.refactoring.title}`, exact: true })).toBeVisible();
    await first.syncNow();
    assert((await libraryState(first.app)).books.find((book) => book.id === refactoring)?.starred).toBe(true);
  });
});
