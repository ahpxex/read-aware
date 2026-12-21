/**
 * Calibre Import brings a Calibre library over: the book file, and the
 * title, authors, tags, rating, publisher and cover curated in Calibre. The
 * library is built here, in Calibre's own schema, and the folder picker is
 * answered through Understudy's stand-in.
 */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { writePng } from "./images";
import { launchReadAware, REPO_ROOT } from "./readaware";
import { BOOKS, closeDetails, closeSettings, coverOf, openDetails, openPluginPage } from "./ui";

/** The schema of a library Calibre 9.19 created; the plugin's own tests read it too. */
const SCHEMA = join(REPO_ROOT, "plugins/calibre-import/tests/fixtures/calibre-9.19-schema.sql");

/** What the reader set in Calibre, unlike what the file itself says. */
const CALIBRE = {
  title: "Questions That Solve Problems",
  author: "Warren Berger",
  tag: "Thinking",
  publisher: "Bloomsbury",
} as const;

/** A Calibre library holding Berger's book, as Calibre lays one out. */
function calibreLibrary(root: string): string {
  const library = join(root, "Calibre Library");
  const folder = "Warren Berger/Questions That Solve Problems (1)";
  mkdirSync(join(library, folder), { recursive: true });
  copyFileSync(BOOKS.berger.file, join(library, folder, "Questions That Solve Problems - Warren Berger.epub"));
  writePng(join(library, folder, "cover.jpg"), 240, 360, [40, 70, 120]);
  const db = new Database(join(library, "metadata.db"), { create: true });
  try {
    db.run(readFileSync(SCHEMA, "utf8"));
    db.run(
      `INSERT INTO books (id, title, sort, author_sort, path, uuid, has_cover)
       VALUES (1, ?, ?, 'Berger, Warren', ?, 'e2e-berger', 1)`,
      [CALIBRE.title, CALIBRE.title, folder],
    );
    db.run("INSERT INTO authors (id, name, sort) VALUES (1, ?, 'Berger, Warren')", [CALIBRE.author]);
    db.run("INSERT INTO books_authors_link (book, author) VALUES (1, 1)");
    db.run("INSERT INTO tags (id, name) VALUES (1, ?)", [CALIBRE.tag]);
    db.run("INSERT INTO books_tags_link (book, tag) VALUES (1, 1)");
    db.run("INSERT INTO publishers (id, name) VALUES (1, ?)", [CALIBRE.publisher]);
    db.run("INSERT INTO books_publishers_link (book, publisher) VALUES (1, 1)");
    db.run("INSERT INTO ratings (id, rating) VALUES (1, 8)");
    db.run("INSERT INTO books_ratings_link (book, rating) VALUES (1, 1)");
    db.run(
      "INSERT INTO data (book, format, uncompressed_size, name) VALUES (1, 'EPUB', 1, 'Questions That Solve Problems - Warren Berger')",
    );
  } finally {
    db.close();
  }
  return library;
}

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
    await expect(page).toContainText("Imported 1 Already on your shelf 0");
    await closeSettings(app);

    // Calibre's title and cover, not the file's.
    const cover = coverOf(app, CALIBRE.title);
    await expect(cover.locator("img[src]")).toHaveAttribute("src", /^rablob:\/\/localhost\/cover\//);
    await expect(coverOf(app, BOOKS.berger.title)).toHaveCount(0);

    const details = await openDetails(app, CALIBRE.title);
    await expect(details.getByRole("heading", { name: CALIBRE.title })).toBeVisible();
    await expect(details.getByText(CALIBRE.author, { exact: true }).first()).toBeVisible();
    await expect(details.getByText(CALIBRE.tag, { exact: true })).toBeVisible();
    await expect(
      details.getByRole("button", { name: new RegExp(`^Information: epub · ${CALIBRE.publisher}`) }),
    ).toBeVisible();
    await closeDetails(app);
  });

  test("running it again skips the books it brought over before", async () => {
    const page = await openPluginPage(app, "Calibre Import");
    await app.standIns.queue("dialog.open", [library]);
    await page.getByRole("button", { name: "Import again…" }).click();
    await app.standIns.waitForRequest("dialog.open");

    await expect(page).toContainText("Imported 0 Already on your shelf 0 Imported earlier 1", { timeout: 30_000 });
    await expect(page.getByText("Import finished", { exact: true })).toBeVisible();
    await closeSettings(app);
    await expect(coverOf(app, CALIBRE.title)).toHaveCount(1);
  });
});
