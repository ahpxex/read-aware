/** A Calibre library as Calibre lays one out, for the tests of importing one. */
import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writePng } from "./images";
import { REPO_ROOT } from "./readaware";
import { BOOKS } from "./ui";

/** The schema of a library Calibre 9.19 created; the plugin's own tests read it too. */
const SCHEMA = join(REPO_ROOT, "plugins/calibre-import/tests/fixtures/calibre-9.19-schema.sql");

/** What the reader set in Calibre, unlike what the file itself says. */
export const CALIBRE = {
  title: "Questions That Solve Problems",
  author: "Warren Berger",
  tag: "Thinking",
  publisher: "Bloomsbury",
} as const;

/** A Calibre library holding Berger's book, as Calibre lays one out. */
export function calibreLibrary(root: string): string {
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
