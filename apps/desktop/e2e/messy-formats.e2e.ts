/**
 * `messy-books.e2e.ts` for the other formats: files that are not what their
 * format says, imported and read by the app itself. The native side tells their
 * format, unpacks the archives and Kindle books and finds their titles, and the
 * system's webview lays them out. Every fault that the tables of
 * `messy-format.ts` know is in a book of its own here, which is turned to its
 * last page and back; the runtime suites do so with random ones in Chrome.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LaunchedApp, test } from "@ahpx/understudy";
import { FORMAT_NAMES, type FormatName, formatOf } from "../../web/tests/helpers/messy-formats";
import type { MessyFile } from "../../web/tests/helpers/messy-format";
import type { PlainText } from "../../web/tests/helpers/messy-text";
import { launchReadAware } from "./readaware";
import { closeSettings, leaveReader, openBook, openSettings } from "./ui";
import { walkOpenBook } from "./walk";

/** Books are opened by the dozen here: each is no longer than its faults need. */
const TEXT: PlainText = { chapters: 3, paragraphs: 3, length: 200, script: "latin" };

/** "pdf lostPage" as a title, in words of which none begins another: "Pdf LostPage". */
const titleOf = (format: FormatName, fault: string) =>
  [format, fault].map((word) => word[0]!.toUpperCase() + word.slice(1)).join(" ");

type Book = MessyFile & { title: string };
async function booksOf(format: FormatName): Promise<Book[]> {
  const books: Book[] = [];
  const contents = new Set<string>();
  for (const fault of ["sound", ...Object.keys(formatOf(format).faults)]) {
    const title = titleOf(format, fault);
    const file = await formatOf(format).make({ ...TEXT, title }, fault === "sound" ? [] : [fault]);
    // Two faults may come to the same file, and the shelf has a book once.
    const content = Bun.SHA256.hash(file.bytes, "hex");
    if (file.hopeless || contents.has(content)) continue;
    contents.add(content);
    // A file without a title in it is called by its name.
    books.push({ ...file, name: title + file.name.slice(file.name.indexOf(".")), title });
  }
  return books;
}

describe.each(FORMAT_NAMES)("%s files that are not what their format says", (format) => {
  let app: LaunchedApp;
  let books: Book[];
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-messy-formats-"));

  beforeAll(async () => {
    books = await booksOf(format);
    const library = books.map(({ name, bytes }) => {
      const file = join(files, name);
      writeFileSync(file, bytes);
      return file;
    });
    app = await launchReadAware({ library, errors: [/BookParseError/] });
    const settings = await openSettings(app, "Appearance");
    await settings.getByRole("switch", { name: "Reduce motion" }).click();
    await closeSettings(app);
  }, 120_000);
  afterAll(async () => {
    await app?.close();
    rmSync(files, { recursive: true, force: true });
  });

  test("each is on the shelf under its title", async () => {
    const shelf = await app.invoke<{ title: string }[]>("library_load");
    assert(shelf.map(({ title }) => title).toSorted()).toEqual(books.map(({ title }) => title).toSorted());
  });

  test("each is turned to its last page and back", async () => {
    const failures: string[] = [];
    for (const { title, words } of books) {
      try {
        await openBook(app, title);
        await walkOpenBook(app, words);
      } catch (error) {
        failures.push(`${title}: ${error instanceof Error ? error.message : String(error)}`);
      }
      await leaveReader(app);
    }
    assert(failures).toEqual([]);
  }, 300_000);
});
