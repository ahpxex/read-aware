/**
 * A shelf of books through the reader's own WebDAV server: one press of Sync
 * now (or the sync that connecting starts) works through the whole queue,
 * however many rounds that takes, and a server that takes no more for a while
 * interrupts it without ending it. The waits themselves, and what follows
 * them, are in the integration suite (TransportSyncGroup.integration.test.tsx)
 * and in specs/sync/transport-run.qnt.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { join } from "node:path";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { writeLibrary } from "../sandbox/books";
import { FakeWebdav } from "./fake-webdav";
import { launchReadAware, REPO_ROOT } from "./readaware";
import { RESUMES_BY_ITSELF, SYNCED, syncButton, syncHeading, syncIndicator, syncStatus } from "./sync";
import { closeSettings } from "./ui";
import { connectWebdav, importUnsent, installWebdav, openWebdavSettings, PASSWORD, USERNAME } from "./webdav";

/** Files a round uploads (`blobBatchSize`); a shelf of these many times over. */
const ROUND = 8;
const ON_THE_SHELF = 3 * ROUND + 1;
/** More than the page has room for at first, after a round of them went up. */
const IMPORTED_LATER = 4 * ROUND + 1;

const BOOKS = writeLibrary(join(REPO_ROOT, "target/e2e-books"), {
  count: ON_THE_SHELF + IMPORTED_LATER,
  chapters: 2,
  kilobytes: 2,
  megabytes: 0,
  seed: 31,
});

describe("a shelf of books synced through a WebDAV server", () => {
  let app: LaunchedApp;
  const dav = FakeWebdav.start(USERNAME, PASSWORD);
  const isBookFile = (path: string) => path.startsWith("/ReadAware/blobs/bookfile");
  const bookFiles = () => [...dav.files("/ReadAware/blobs").keys()].filter(isBookFile);

  beforeAll(async () => {
    app = await launchReadAware({ library: BOOKS.slice(0, ON_THE_SHELF) });
    await installWebdav(app);
  });
  afterAll(async () => {
    await app?.close();
    await dav.stop();
  });

  test("connecting sends every book, not one round of them", async () => {
    // Waits for "Last synced" with nothing left to send, and presses nothing.
    await connectWebdav(app, dav, "fresh");
    assert(bookFiles()).toHaveLength(ON_THE_SHELF);
  });

  test("a server that takes no more partway: the page says when it goes on, and one Sync now sends the rest", async () => {
    const settings = await importUnsent(app, BOOKS.slice(ON_THE_SHELF));
    const syncNow = syncButton(settings);

    // Enough for the covers and the first files, which stay on the server.
    dav.allowance = 110;
    await syncNow.click();
    await expect(syncStatus(settings)).toHaveText(RESUMES_BY_ITSELF, { timeout: 30_000 });
    await expect(syncHeading(settings)).toHaveText(/^\d+ books? not uploaded yet$/);
    const sent = bookFiles().length;
    assert(sent).toBeGreaterThan(ON_THE_SHELF);
    assert(sent).toBeLessThan(ON_THE_SHELF + IMPORTED_LATER);

    // Those waiting are on the page by their covers: the first of them, and all of them in the same place when asked.
    const waiting = settings
      .getByRole("list", { name: "Books being uploaded" })
      .getByRole("button", { name: /^(?!.* Uploaded$)/ });
    const left = ON_THE_SHELF + IMPORTED_LATER - sent;
    await settings.getByRole("button", { name: /^\d+ more$/ }).click();
    await expect(waiting).toHaveCount(left);
    await expect(app.getByRole("dialog")).toHaveCount(1);
    await settings.getByRole("button", { name: "Show fewer" }).click();
    await expect(settings.getByRole("button", { name: /^\d+ more$/ })).toBeVisible();

    // Nothing moves while it waits, so the header shows nothing.
    await closeSettings(app);
    await expect(syncIndicator(app)).toHaveCount(0);

    dav.allowance = null;
    const again = await openWebdavSettings(app);
    await syncButton(again).click();
    await expect(syncStatus(again)).toHaveText(SYNCED, { timeout: 60_000 });
    assert(bookFiles()).toHaveLength(ON_THE_SHELF + IMPORTED_LATER);
    // What the first round sent was not sent again.
    const moved = dav.moved.filter(isBookFile);
    assert(moved).toHaveLength(new Set(moved).size);
    await closeSettings(app);
  });
});
