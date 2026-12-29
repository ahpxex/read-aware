/**
 * Books kept in a folder the reader chose, on another drive that is not always
 * there: the files move while the app is used, open from their new place,
 * wait for the drive when it is away, and come back to the data folder.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware, raBinary, REPO_ROOT, run } from "./readaware";
import { type OtherVolume, otherVolume } from "./volume";
import { BOOKS, closeSettings, coverOf, leaveReader, openBook, openSettings } from "./ui";

/** The mover leaves the launch to the shelf for a few seconds, and then has two small books to move. */
const MOVED = { timeout: 45_000 };

describe("a folder for book files", () => {
  let app: LaunchedApp;
  const files = realpathSync.native(mkdtempSync(join(tmpdir(), "readaware-e2e-storage-")));
  let volume: OtherVolume;
  let folder: string;

  /** The book files a folder holds; the marker and the covers are not among them. */
  const booksIn = (directory: string) =>
    existsSync(directory) ? readdirSync(directory).filter((name) => name.startsWith("bookfile")) : [];
  const dataFolder = () => join(app.profile.dataDir, "blobs");
  const storage = () => openSettings(app, "Data & Sync");
  const eventually = async (check: () => boolean, what: string) => {
    const deadline = Date.now() + MOVED.timeout;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`Not in time: ${what}`);
      await Bun.sleep(100);
    }
  };

  beforeAll(async () => {
    volume = await otherVolume();
    folder = join(volume.folder, "ReadAware Books");
    app = await launchReadAware({
      library: [BOOKS.refactoring.file, BOOKS.berger.file],
      // A book is opened while its drive is away.
      errors: [/opening book failed .* cannot be reached/],
    });
  });
  afterAll(async () => {
    await app?.close();
    await volume?.release();
    rmSync(files, { recursive: true, force: true });
  });

  test("choosing a folder moves the books there and nothing else", async () => {
    assert(booksIn(dataFolder())).toHaveLength(2);
    await app.standIns.queue("dialog.open", [volume.folder]);
    const settings = await storage();
    await expect(settings.getByText("Kept in the ReadAware data folder.")).toBeVisible();
    await settings.getByRole("button", { name: "Change…" }).click();
    await expect(settings.getByText(folder)).toBeVisible();
    const { request } = await app.standIns.waitForRequest("dialog.open");
    assert(request).toMatchObject({ title: "Choose where ReadAware keeps your book files", directory: true });

    await eventually(() => booksIn(folder).length === 2, "both books are in the folder");
    await expect(settings.getByRole("progressbar")).toHaveCount(0, MOVED);
    await expect(settings.getByRole("alert")).toHaveCount(0);
    // The folder is shown where it is.
    await app.standIns.queue("opener.reveal", true);
    await settings.getByRole("button", { name: "Reveal", exact: true }).last().click();
    const reveal = await app.standIns.waitForRequest("opener.reveal");
    assert((reveal.request as { path: string }).path).toBe(folder);
    // The old copies go once nothing can still be reading them.
    await eventually(() => booksIn(dataFolder()).length === 0, "the data folder holds no book");
    await closeSettings(app);
  }, 120_000);

  test("a moved book opens, and one imported afterwards goes straight to the folder", async () => {
    await openBook(app, BOOKS.refactoring.title);
    await leaveReader(app);
    await app.standIns.queue("dialog.open", [BOOKS.karamazov.file]);
    await app.getByRole("button", { name: "Import", exact: true }).click();
    await expect(coverOf(app, BOOKS.karamazov.title)).toBeVisible();
    assert(booksIn(folder)).toHaveLength(3);
    assert(booksIn(dataFolder())).toHaveLength(0);
  });

  test("`ra` finds the books where they are", async () => {
    const exported = join(files, "exported");
    mkdirSync(exported);
    await run([raBinary(), "--data-dir", app.profile.dataDir, "books", "export", "--all", "--to", exported], REPO_ROOT);
    assert(readdirSync(exported)).toHaveLength(3);
    const original = readFileSync(BOOKS.refactoring.file);
    assert(readdirSync(exported).some((name) => readFileSync(join(exported, name)).equals(original))).toBe(true);
  });

  test("with the drive away the shelf stays, a book says why it does not open, and the folder can be pointed to", async () => {
    // A book was read from it a moment ago; the app must not keep the drive from being ejected.
    const elsewhere = await volume.moveElsewhere();
    app = await app.restart();
    await expect(coverOf(app, BOOKS.refactoring.title)).toBeVisible();
    await coverOf(app, BOOKS.berger.title).click();
    await expect(app.getByText(/The folder your books are kept in can’t be reached/).first()).toBeVisible();
    app = await app.restart();

    const settings = await storage();
    await expect(settings.getByText(`3 books are in ${folder}, which can’t be reached.`)).toBeVisible();
    // The folder the reader names is the one with these books in it: found, not copied.
    await app.standIns.queue("dialog.open", [elsewhere]);
    await settings.getByRole("button", { name: "Change…" }).click();
    await expect(settings.getByText(join(elsewhere, "ReadAware Books"))).toBeVisible();
    await expect(settings.getByRole("alert")).toHaveCount(0);
    await closeSettings(app);
    assert(booksIn(join(elsewhere, "ReadAware Books"))).toHaveLength(3);
    await openBook(app, BOOKS.berger.title);
    await leaveReader(app);
  }, 120_000);

  test("going back to the data folder brings every book home", async () => {
    const settings = await storage();
    await settings.getByRole("button", { name: "Use the data folder" }).click();
    await expect(settings.getByText("Kept in the ReadAware data folder.")).toBeVisible();
    await eventually(() => booksIn(dataFolder()).length === 3, "every book is in the data folder");
    await eventually(() => booksIn(join(volume.folder, "ReadAware Books")).length === 0, "the folder holds no book");
    await closeSettings(app);
    await openBook(app, BOOKS.refactoring.title);
  }, 120_000);

  test("books in a folder that is gone for good stay on the shelf without their files", async () => {
    await leaveReader(app);
    await app.standIns.queue("dialog.open", [volume.folder]);
    let settings = await storage();
    await settings.getByRole("button", { name: "Change…" }).click();
    await eventually(() => booksIn(dataFolder()).length === 0, "the data folder holds no book");
    await expect(settings.getByRole("progressbar")).toHaveCount(0, MOVED);
    const lost = await volume.moveElsewhere();
    app = await app.restart();

    settings = await storage();
    const giveUp = settings.getByRole("button", { name: "Stop looking for them" });
    await giveUp.click();
    const question = app.getByRole("dialog", { name: "Stop looking for these files?" });
    await expect(question).toContainText("3 books stay on your shelf with their notes and progress");
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toHaveCount(0);
    await giveUp.click();
    await question.getByRole("button", { name: "Stop looking for them" }).click();
    await expect(giveUp).toHaveCount(0);
    await closeSettings(app);

    await expect(coverOf(app, BOOKS.refactoring.title)).toBeVisible();
    // The missing drive's files are left as they are.
    assert(booksIn(join(lost, "ReadAware Books"))).toHaveLength(3);
  }, 120_000);
});
