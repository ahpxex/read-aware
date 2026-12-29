/**
 * Two devices syncing through the reader's own WebDAV server, with the fault
 * proxy in front of it: both syncing at the same moment, a stored batch whose
 * answer never arrives, and the password changed on the server while a sync
 * is on its way.
 *
 * The server does not implement MOVE, so the plugin puts book files in place
 * with a plain PUT (the per-PR suite, sync.e2e.ts, covers the main path, a
 * staged copy moved into place).
 *
 * Both devices reach the server through one proxy lane, at one address: the
 * plugin's settings roam with the library, so a device given another address
 * for the same server would take the other's on its next pull and be asked to
 * reconnect. WebDAV syncs only when asked, so a fault injected while one
 * device syncs meets that device's requests alone.
 */
import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { FakeWebdav } from "../fake-webdav";
import { FaultProxy } from "../fault-proxy";
import { bookIds, commit, Device, expectConverged } from "../faulty-sync";
import { launchReadAware } from "../readaware";
import { syncStatus } from "../sync";
import { BOOKS, closeSettings, leaveReader, openBook } from "../ui";
import {
  connectWebdav,
  installWebdav,
  NEW_PASSWORD,
  openWebdavSettings,
  PASSWORD,
  syncWebdav,
  USERNAME,
} from "../webdav";

/** The writes that fail on purpose here: an answer that never arrives, and the old password. */
const REFUSED_WRITES = [
  /^\[sync\] manual sync failed · AppError: webdav: PUT \S+ (?:failed: Plugin network request failed|answered 401)$/,
];

/** Batches of events a device writes, `events/<device>/<n>.json`. */
const BATCH_PUT = { method: "PUT", path: /\/ReadAware\/events\/[^/]+\/\d+\.json$/ };

describe("two devices syncing through a WebDAV server on a faulty network", () => {
  const dav = FakeWebdav.start(USERNAME, PASSWORD, { move: false });
  const proxy = FaultProxy.start(new URL(dav.url).origin);
  let first: Device;
  let second: Device;
  let devices: Device[];
  let refactoring: string;
  const lane = proxy.lane("server");
  /** The server as both devices know it: through the proxy, at its path. */
  const server = { url: lane.url(new URL(dav.url).pathname) };
  /** WebDAV syncs only when asked: convergence presses Sync now on every device. */
  const converge = () => expectConverged(devices, { nudge: (device) => syncWebdav(device.app) });

  beforeAll(async () => {
    const [one, two]: LaunchedApp[] = await Promise.all([
      launchReadAware({ library: [BOOKS.refactoring.file], errors: REFUSED_WRITES }),
      launchReadAware(),
    ]);
    first = new Device("first", one!, lane);
    second = new Device("second", two!, lane);
    devices = [first, second];
    await Promise.all([installWebdav(first.app), installWebdav(second.app)]);
    await connectWebdav(first.app, server, "fresh");
    await connectWebdav(second.app, server, "existing");
    [refactoring] = await bookIds(first.app, BOOKS.refactoring.title);
  });
  afterAll(async () => {
    await Promise.allSettled([first?.app.close(), second?.app.close()]);
    proxy.stop();
    await dav.stop();
  });

  test("on a server without MOVE, the book file is put in place directly and opens on the other device", async () => {
    // Asked once, refused, and never moved anything.
    assert(dav.methods).toContain("MOVE");
    assert(dav.moved).toEqual([]);
    assert([...dav.files("/ReadAware/blobs").keys()]).not.toEqual([]);
    assert([...dav.files("/ReadAware/staging").keys()]).toEqual([]);
    await openBook(second.app, BOOKS.refactoring.title);
    await expect(second.app.getByText("Could not open this book")).toHaveCount(0);
    await leaveReader(second.app);
  });

  test("two devices that sync at the same moment both land everything", async () => {
    await commit(first.app, {
      type: "highlight.created",
      payload: { highlightId: crypto.randomUUID(), bookId: refactoring, text: "from the first device" },
    });
    await commit(second.app, {
      type: "highlight.created",
      payload: { highlightId: crypto.randomUUID(), bookId: refactoring, text: "from the second device" },
    });
    await Promise.all(devices.map((device) => syncWebdav(device.app)));
    const state = await converge();
    assert(state.annotations.map((row) => row.text).sort((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual([
      "from the first device",
      "from the second device",
    ]);
  });

  test("a batch the server stored but whose answer was lost is not applied twice", async () => {
    const lost = lane.inject(BATCH_PUT, { kind: "lose-response" });
    const highlightId = crypto.randomUUID();
    await commit(first.app, {
      type: "highlight.created",
      payload: { highlightId, bookId: refactoring, text: "sent once, acknowledged never" },
    });
    const settings = await openWebdavSettings(first.app);
    await settings.getByRole("button", { name: "Sync now" }).click();
    await lost.waitForHits(1, 30_000);
    await closeSettings(first.app);
    const state = await converge();
    assert(state.annotations.filter((row) => row.id === highlightId)).toHaveLength(1);
  });

  test("the password changed on the server while a sync is on its way is asked for, and nothing is lost", async () => {
    const highlightId = crypto.randomUUID();
    await commit(first.app, {
      type: "highlight.created",
      payload: { highlightId, bookId: refactoring, text: "written before the password changed" },
    });
    // The sync's first write waits at the proxy while the password changes.
    const held = lane.inject({ method: "PUT" }, { kind: "hold", at: "request" });
    const settings = await openWebdavSettings(first.app);
    await settings.getByRole("button", { name: "Sync now" }).click();
    await held.waitForHits(1, 30_000);
    dav.changePassword(NEW_PASSWORD);
    held.release();
    await expect(syncStatus(first.app, settings)).toHaveText(
      "The sync server didn’t accept the username or password. Check them in the plugin’s settings.",
      { timeout: 30_000 },
    );
    for (const device of devices) {
      const page = device === first ? settings : await openWebdavSettings(device.app);
      // The field stores the password when it loses focus.
      const password = page.getByRole("form").getByRole("textbox", { name: "Password" });
      await password.fill(NEW_PASSWORD);
      await password.press("Tab");
      await closeSettings(device.app);
    }
    const state = await converge();
    assert(state.annotations.filter((row) => row.id === highlightId)).toHaveLength(1);
  });
});
