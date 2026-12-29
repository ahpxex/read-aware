/**
 * A complete backup restored on a device that syncs. Restoring merges the
 * backup's history into the device's log (docs/features/full-backup.md): what
 * only the backup had is queued to send like the device's own unsent changes,
 * and what the device already had is left as it is. So a backup from another
 * library reaches the account's other devices, once, even when the answer to
 * that upload is lost; and the device's own older backup brings back nothing
 * removed since.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, test } from "@ahpx/understudy";
import { bookIds, commit, type Device, expectConverged, FaultyRelay, libraryState } from "../faulty-sync";
import { launchReadAware } from "../readaware";
import { BOOKS, closeSettings, coverOf, leaveReader, openBook, openSettings } from "../ui";

const PASSWORD = "correct horse battery";
const PUSH = { method: "POST", path: /^\/v1\/events$/ };

/** Saves a complete backup of `app`'s library to `path`, as the reader does from Data & Sync. */
async function backUp(app: LaunchedApp, path: string): Promise<void> {
  await app.standIns.queue("dialog.save", path);
  const settings = await openSettings(app, "Data & Sync");
  await settings.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = app.getByRole("dialog", { name: "Export a backup" });
  await dialog.getByRole("textbox", { name: "Backup password" }).fill(PASSWORD);
  await dialog.getByRole("textbox", { name: "Confirm password" }).fill(PASSWORD);
  await dialog.getByRole("button", { name: "Choose where to save…" }).click();
  await expect(app.getByRole("status").filter({ hasText: "Complete encrypted backup saved." })).toBeVisible({
    timeout: 30_000,
  });
  await closeSettings(app);
}

/** Restores the backup at `path` into `app`'s library and reloads it; returns how many history entries it merged. */
async function restore(app: LaunchedApp, path: string): Promise<number> {
  await app.standIns.queue("dialog.open", [path]);
  const settings = await openSettings(app, "Data & Sync");
  await settings.getByRole("button", { name: "Restore", exact: true }).click();
  const dialog = app.getByRole("dialog", { name: "Restore a backup" });
  await dialog.getByRole("textbox", { name: "Backup password" }).fill(PASSWORD);
  await dialog.getByRole("button", { name: "Choose backup file" }).click();
  await dialog.getByRole("button", { name: "Merge into this library" }).click({ timeout: 30_000 });
  const merged = dialog.getByText(/^Merged \d+ history entr(?:y|ies), \d+ files?\b/);
  await expect(merged).toBeVisible({ timeout: 60_000 });
  const entries = Number((await merged.textContent())?.match(/^Merged (\d+)/)?.[1]);
  // The button reloads the page from its own click handler (see files.e2e.ts),
  // so the click can report back before or after the page goes. A mark left on
  // the page tells the reloaded page from the one that is still going.
  await app.evaluate(() => {
    (window as { restoreE2eMark?: boolean }).restoreE2eMark = true;
  });
  await dialog
    .getByRole("button", { name: "Reload restored library" })
    .click()
    .catch((error: { code?: string }) => {
      if (error.code !== "understudy/navigated") throw error;
    });
  await expect(async () => {
    const marked = await app.evaluate(() => (window as { restoreE2eMark?: boolean }).restoreE2eMark === true);
    assert(marked).toBe(false);
  }).toPass({ timeout: 30_000 });
  await app.waitUntilReady();
  return entries;
}

const notesOf = async (app: App) =>
  (await libraryState(app)).annotations.filter((row) => row.type === "note").map((row) => row.content);

describe("a complete backup restored on a device that syncs", () => {
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-sync-restore-"));
  let net: FaultyRelay;
  let first: Device;
  let second: Device;
  let devices: Device[];
  let refactoring: string;

  beforeAll(async () => {
    net = await FaultyRelay.start();
    [first, second] = await net.devicesOf(["first", { library: [BOOKS.refactoring.file] }], ["second"]);
    devices = [first, second];
    await first.connect("new");
    await second.connect("existing");
    [refactoring] = await bookIds(first.app, BOOKS.refactoring.title);
  });
  afterAll(async () => {
    await net?.stop();
    rmSync(files, { recursive: true, force: true });
  });

  test("a backup of another library reaches the other devices once, even when the answer to its upload is lost", async () => {
    // A library that never synced: Berger, with a note written in it.
    const backup = join(files, "other-library.age");
    let other: LaunchedApp | undefined = await launchReadAware({ library: [BOOKS.berger.file] });
    try {
      const [berger] = await bookIds(other, BOOKS.berger.title);
      await commit(other, {
        type: "note.created",
        payload: {
          noteId: crypto.randomUUID(),
          bookId: berger!,
          quotedText: "a question",
          body: "from the old library",
        },
      });
      await backUp(other, backup);
    } finally {
      await other.close();
      other = undefined;
    }

    // The upload of what the restore brought is stored by the relay, but its
    // answer never reaches the first device: it sends it again.
    const lost = first.lane.inject(PUSH, { kind: "lose-response" });
    assert(await restore(first.app, backup)).toBeGreaterThan(0);
    await lost.waitForHits(1, 60_000);

    const state = await expectConverged(devices);
    assert(state.books.filter((book) => BOOKS.berger.title.test(book.title))).toHaveLength(1);
    assert(state.annotations.filter((row) => row.content === "from the old library")).toHaveLength(1);
    // The book's file came too: the second device opens it.
    await expect(coverOf(second.app, BOOKS.berger.title)).toBeVisible({ timeout: 30_000 });
    await openBook(second.app, BOOKS.berger.title);
    await expect(second.app.getByText("Could not open this book")).toHaveCount(0);
    await leaveReader(second.app);
  });

  test("a device's own older backup, restored after a note was removed elsewhere, does not bring it back", async () => {
    const noteId = crypto.randomUUID();
    await commit(first.app, {
      type: "note.created",
      payload: { noteId, bookId: refactoring, quotedText: "a passage", body: "written before the backup" },
    });
    await expectConverged(devices);
    const backup = join(files, "first.age");
    await backUp(first.app, backup);

    // After the backup, the second device removes the note and the first hears of it.
    await commit(second.app, { type: "note.removed", payload: { noteId } });
    await expectConverged(devices);
    assert(await notesOf(first.app)).not.toContain("written before the backup");

    // The restore finds no history the device lacks, so it has nothing to
    // send; the note stays removed on every device.
    assert(await restore(first.app, backup)).toBe(0);
    const state = await expectConverged(devices);
    assert(state.annotations.find((row) => row.id === noteId)).toBeUndefined();
  });
});
