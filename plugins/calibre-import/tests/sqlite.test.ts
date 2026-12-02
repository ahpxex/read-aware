import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { columnsOf, openSqlite } from "../src/sqlite";

const dir = mkdtempSync(join(tmpdir(), "calibre-sqlite-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let counter = 0;
/** A database SQLite itself wrote, as the bytes the plugin would read. */
function build(setup: (db: Database) => void, pragmas: string[] = []): Uint8Array {
  const path = join(dir, `db-${counter++}.sqlite`);
  const db = new Database(path, { create: true });
  for (const pragma of pragmas) db.run(pragma);
  setup(db);
  db.close();
  return new Uint8Array(readFileSync(path));
}

test("rows of a small table, with the INTEGER PRIMARY KEY read from the rowid", () => {
  const bytes = build((db) => {
    db.run(
      "CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL, series_index REAL, cover BLOB, n INTEGER)",
    );
    db.run("INSERT INTO books VALUES (7, 'Dune', 1.5, x'00ff10', 42), (9, '三体', 2, NULL, -3)");
  });
  const db = openSqlite(bytes);
  expect(db.tables()).toEqual(["books"]);
  expect(db.columns("BOOKS")).toEqual(["id", "title", "series_index", "cover", "n"]);
  const rows = db.rows("books");
  expect(rows).toHaveLength(2);
  expect(rows[0]).toEqual({ id: 7, title: "Dune", series_index: 1.5, cover: new Uint8Array([0, 255, 16]), n: 42 });
  expect(rows[1]).toEqual({ id: 9, title: "三体", series_index: 2, cover: null, n: -3 });
});

test("every integer width round-trips", () => {
  const values = [
    0,
    1,
    -1,
    127,
    -128,
    32767,
    -32768,
    8388607,
    -8388608,
    2147483647,
    -2147483648,
    140737488355327,
    -140737488355328,
    2 ** 53 - 1,
    -(2 ** 53 - 1),
  ];
  const bytes = build((db) => {
    db.run("CREATE TABLE ints (v INTEGER)");
    const insert = db.prepare("INSERT INTO ints VALUES (?)");
    for (const value of values) insert.run(value);
  });
  expect(
    openSqlite(bytes)
      .rows("ints")
      .map((row) => row.v),
  ).toEqual(values);
});

test("a table spanning interior pages, with values overflowing onto overflow chains", () => {
  const long = "长".repeat(3000) + "end";
  const bytes = build(
    (db) => {
      db.run("CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT)");
      const insert = db.prepare("INSERT INTO t (body) VALUES (?)");
      db.transaction(() => {
        for (let i = 0; i < 3000; i++) insert.run(i % 500 === 0 ? long : `row ${i}`);
      })();
    },
    ["PRAGMA page_size = 1024"],
  );
  const rows = openSqlite(bytes).rows("t");
  expect(rows).toHaveLength(3000);
  expect(rows.map((row) => row.id)).toEqual(Array.from({ length: 3000 }, (_, i) => i + 1));
  expect(rows[500]!.body).toBe(long);
  expect(rows[1]!.body).toBe("row 1");
});

test("rows written before ALTER TABLE ADD COLUMN read the new column as null", () => {
  const bytes = build((db) => {
    db.run("CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT)");
    db.run("INSERT INTO t VALUES (1, 'old')");
    db.run("ALTER TABLE t ADD COLUMN b TEXT DEFAULT 'x'");
    db.run("INSERT INTO t VALUES (2, 'new', 'y')");
  });
  expect(openSqlite(bytes).rows("t")).toEqual([
    { id: 1, a: "old", b: null },
    { id: 2, a: "new", b: "y" },
  ]);
});

test("views, indexes and WITHOUT ROWID tables are not offered as tables", () => {
  const bytes = build((db) => {
    db.run("CREATE TABLE a (id INTEGER PRIMARY KEY, name TEXT UNIQUE)");
    db.run("CREATE INDEX a_name ON a (name)");
    db.run("CREATE VIEW v AS SELECT * FROM a");
    db.run("CREATE TABLE w (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID");
  });
  expect(openSqlite(bytes).tables()).toEqual(["a"]);
});

test("a UTF-16 database decodes its text", () => {
  const bytes = build(
    (db) => {
      db.run("CREATE TABLE t (s TEXT)");
      db.run("INSERT INTO t VALUES ('Größe · 书')");
    },
    ["PRAGMA encoding = 'UTF-16le'"],
  );
  expect(openSqlite(bytes).rows("t")[0]!.s).toBe("Größe · 书");
});

test("a WAL-mode database and files that are no database are refused", () => {
  const wal = build((db) => {
    db.run("PRAGMA journal_mode = WAL");
    db.run("CREATE TABLE t (s TEXT)");
  });
  expect(() => openSqlite(wal)).toThrow("WAL");
  expect(() => openSqlite(new TextEncoder().encode("not a database at all, definitely not one".repeat(4)))).toThrow(
    "Not a SQLite database",
  );
  expect(() => openSqlite(new Uint8Array(10))).toThrow();
});

test("column declarations: quoting, table constraints and the rowid alias", () => {
  expect(
    columnsOf(`CREATE TABLE books ( id      INTEGER PRIMARY KEY AUTOINCREMENT,
                             title     TEXT NOT NULL DEFAULT 'Unknown' COLLATE NOCASE,
                             "odd, name" TEXT, [br] INT, \`bt\` TEXT,
                             CHECK(rating > -1 AND rating < 11), UNIQUE(title, "odd, name"))`),
  ).toEqual({ columns: ["id", "title", "odd, name", "br", "bt"], rowidColumn: "id" });
  // INT PRIMARY KEY is not a rowid alias.
  expect(columnsOf("CREATE TABLE t (id INT PRIMARY KEY, v TEXT)").rowidColumn).toBeNull();
});
