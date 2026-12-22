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

test("payloads of every size around the page's local limit read back whole", () => {
  // 512-byte pages keep at most 477 bytes of a cell local: the rows below cross
  // that limit, the shorter prefix a spilling cell keeps, and one and two overflow pages.
  const lengths = Array.from({ length: 1100 }, (_, i) => i + 1);
  const text = (length: number) => "abcdefghijklmnopqrstuvwxyz".repeat(43).slice(0, length);
  const bytes = build(
    (db) => {
      db.run("CREATE TABLE t (body TEXT)");
      const insert = db.prepare("INSERT INTO t VALUES (?)");
      db.transaction(() => {
        for (const length of lengths) insert.run(text(length));
      })();
    },
    ["PRAGMA page_size = 512"],
  );
  const wrong = openSqlite(bytes)
    .rows("t")
    .flatMap((row, index) => (row.body === text(lengths[index]!) ? [] : [lengths[index]]));
  expect(wrong).toEqual([]);
});

test("names SQLite itself accepts, quotes inside them included, name the row's fields", () => {
  const bytes = build((db) => {
    db.run(`CREATE TABLE "odd table" ("say ""hi""" TEXT, \`tick\`\`ed\` TEXT, 'it''s' TEXT, [a "b" c] TEXT)`);
    db.run(`INSERT INTO "odd table" VALUES ('double', 'backtick', 'single', 'bracket')`);
  });
  const db = openSqlite(bytes);
  expect(db.columns("odd table")).toEqual(['say "hi"', "tick`ed", "it's", 'a "b" c']);
  expect(db.rows("odd table")).toEqual([
    { 'say "hi"': "double", "tick`ed": "backtick", "it's": "single", 'a "b" c': "bracket" },
  ]);
});

test("a file cut short or damaged fails as unreadable, never as fewer or wrong rows", () => {
  const bytes = build(
    (db) => {
      db.run("CREATE TABLE t (body TEXT)");
      for (let i = 0; i < 40; i++) db.run("INSERT INTO t VALUES (?)", [`${i}`.repeat(700)]);
    },
    ["PRAGMA page_size = 512"],
  );
  const unreadable = expect.objectContaining({ code: "calibre/unreadable-database" });
  expect(() => openSqlite(bytes.slice(0, 99))).toThrow(unreadable);
  // Its last page gone, as an interrupted copy leaves it.
  expect(() => openSqlite(bytes.slice(0, bytes.length - 512)).rows("t")).toThrow(unreadable);
  const invalid = (offset: number, value: number) => {
    const copy = bytes.slice();
    copy[offset] = value;
    return copy;
  };
  // Page size 511, a reserved space that leaves too little of the page, a future format.
  expect(() => openSqlite(invalid(17, 0xff))).toThrow(unreadable);
  expect(() => openSqlite(invalid(20, 33))).toThrow(unreadable);
  expect(() => openSqlite(invalid(19, 3))).toThrow(unreadable);
  expect(() => openSqlite(bytes).rows("missing")).toThrow(unreadable);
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
