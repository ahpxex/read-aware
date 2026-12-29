/**
 * Calibre Import brings a Calibre library over: the book file, and the
 * title, authors, tags, rating, publisher and cover curated in Calibre. The
 * library is built here, in Calibre's own schema, and the folder picker is
 * answered through Understudy's stand-in.
 */
import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { CALIBRE, calibreLibrary } from "./calibre-library";
import { launchReadAware } from "./readaware";
import { BOOKS, closeDetails, closeSettings, coverOf, openDetails, openPluginPage, STORED_COVER } from "./ui";

describe("the Calibre Import plugin", () => {
  let app: LaunchedApp;
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-calibre-"));
  const library = calibreLibrary(files);
  beforeAll(async () => {
    app = await launchReadAware({ library: [] });
  });
  afterAll(async () => {
    await app?.close();
    rmSync(files, { recursive: true, force: true });
  });

  test("imports a Calibre library with what the reader set in Calibre", async () => {
    const page = await openPluginPage(app, "Calibre Import");
    await app.standIns.queue("dialog.open", [library]);
    await page.getByRole("button", { name: "Choose Calibre library…" }).click();
    const { request } = await app.standIns.waitForRequest("dialog.open");
    assert(request).toMatchObject({ directory: true, multiple: false });

    await expect(page.getByText("Import finished", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page).toContainText("Import finished Imported 1 Import again");
    await closeSettings(app);

    // Calibre's title and cover, not the file's.
    const cover = coverOf(app, CALIBRE.title);
    await expect(cover.locator("img[src]")).toHaveAttribute("src", STORED_COVER);
    await expect(coverOf(app, BOOKS.berger.title)).toHaveCount(0);

    const details = await openDetails(app, CALIBRE.title);
    await expect(details.getByRole("heading", { name: CALIBRE.title })).toBeVisible();
    await expect(details.getByText(CALIBRE.author, { exact: true }).first()).toBeVisible();
    await expect(details.getByText(CALIBRE.tag, { exact: true })).toBeVisible();
    await expect(
      details.getByRole("button", { name: new RegExp(`^Information: EPUB · ${CALIBRE.publisher}`) }),
    ).toBeVisible();
    await closeDetails(app);
  });

  test("running it again skips the books it brought over before", async () => {
    const page = await openPluginPage(app, "Calibre Import");
    await app.standIns.queue("dialog.open", [library]);
    await page.getByRole("button", { name: "Import again…" }).click();
    await app.standIns.waitForRequest("dialog.open");

    await expect(page).toContainText("Imported 0 Imported earlier 1", { timeout: 30_000 });
    await expect(page.getByText("Import finished", { exact: true })).toBeVisible();
    await closeSettings(app);
    await expect(coverOf(app, CALIBRE.title)).toHaveCount(1);
  });
});
