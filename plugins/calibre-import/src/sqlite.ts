/**
 * A read-only reader for SQLite database files, enough to read every row of
 * a table: the file header, table b-trees (interior and leaf pages, overflow
 * chains) and the record format, per https://www.sqlite.org/fileformat2.html.
 *
 * Why not sql.js: the plugin sandbox has no `fetch`, so a WebAssembly SQLite
 * would ship about a megabyte of wasm inlined into the plugin, which the app
 * embeds on every platform, to answer what a table scan answers. Calibre's
 * metadata.db is a rollback-journal database whose tables are plain rowid
 * tables; scanning them needs none of SQLite's query engine. Index b-trees,
 * WITHOUT ROWID tables and the write-ahead log are deliberately not read:
 * `openSqlite` refuses a file whose header says it is in WAL mode, since the
 * newest rows might live only in the -wal file beside it.
 */

export type SqliteValue = null | number | string | Uint8Array;
export type SqliteRow = Record<string, SqliteValue>;

export class SqliteFormatError extends Error {
  readonly code = "calibre/unreadable-database";
}

const fail = (message: string): never => {
  throw new SqliteFormatError(message);
};

const MAGIC = "SQLite format 3\0";

type Table = { name: string; rootPage: number; columns: string[]; rowidColumn: string | null };

export type SqliteDatabase = {
  /** Every table's name, as sqlite_master lists them. */
  tables(): string[];
  /** The table's declared columns, in order; null when there is no such table. */
  columns(table: string): string[] | null;
  /** Every row of a rowid table, in rowid order. Columns missing from an old row read as null. */
  rows(table: string): SqliteRow[];
};

export function openSqlite(bytes: Uint8Array): SqliteDatabase {
  if (bytes.length < 100) fail("Too short to be a SQLite database");
  for (let i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC.charCodeAt(i)) fail("Not a SQLite database");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rawPageSize = view.getUint16(16);
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
  if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) fail("Invalid page size");
  // Bytes 18/19: file format write/read versions; 2 means WAL mode.
  if (bytes[18] === 2 || bytes[19] === 2) fail("The database is in WAL mode");
  if (bytes[19]! > 2) fail("Unsupported file format version");
  const reserved = bytes[20]!;
  const usable = pageSize - reserved;
  if (usable < 480) fail("Invalid reserved space");
  const encoding = view.getUint32(56);
  const decoder = new TextDecoder(encoding === 2 ? "utf-16le" : encoding === 3 ? "utf-16be" : "utf-8");
  const pageCount = Math.floor(bytes.length / pageSize);

  const pageOffset = (page: number): number => {
    if (!Number.isInteger(page) || page < 1 || page > pageCount) fail(`Page ${page} is outside the file`);
    return (page - 1) * pageSize;
  };

  /** A varint at `at`: its value and length. Values beyond 2^53 lose precision, which rowids here never reach. */
  const varint = (at: number): [number, number] => {
    let value = 0;
    for (let i = 0; i < 8; i++) {
      const byte = bytes[at + i];
      if (byte === undefined) fail("Truncated varint");
      value = value * 128 + (byte! & 0x7f);
      if ((byte! & 0x80) === 0) return [value, i + 1];
    }
    const last = bytes[at + 8];
    if (last === undefined) fail("Truncated varint");
    return [value * 256 + last!, 9];
  };

  /** A table leaf cell's whole payload, following its overflow chain. */
  const payload = (cell: number, size: number, headerEnd: number): Uint8Array => {
    const maxLocal = usable - 35;
    if (size <= maxLocal) return bytes.subarray(headerEnd, headerEnd + size);
    const minLocal = Math.floor(((usable - 12) * 32) / 255) - 23;
    const k = minLocal + ((size - minLocal) % (usable - 4));
    const local = k <= maxLocal ? k : minLocal;
    const out = new Uint8Array(size);
    out.set(bytes.subarray(headerEnd, headerEnd + local), 0);
    let written = local;
    let next = view.getUint32(headerEnd + local);
    const seen = new Set<number>();
    while (written < size) {
      if (next === 0 || seen.has(next)) fail(`Broken overflow chain at cell ${cell}`);
      seen.add(next);
      const start = pageOffset(next);
      const take = Math.min(usable - 4, size - written);
      out.set(bytes.subarray(start + 4, start + 4 + take), written);
      written += take;
      next = view.getUint32(start);
    }
    return out;
  };

  const value = (serial: number, body: Uint8Array, at: number): [SqliteValue, number] => {
    const data = new DataView(body.buffer, body.byteOffset, body.byteLength);
    switch (serial) {
      case 0:
        return [null, 0];
      case 1:
        return [data.getInt8(at), 1];
      case 2:
        return [data.getInt16(at), 2];
      case 3:
        return [(data.getInt8(at) << 16) | data.getUint16(at + 1), 3];
      case 4:
        return [data.getInt32(at), 4];
      case 5:
        return [data.getInt16(at) * 2 ** 32 + data.getUint32(at + 2), 6];
      case 6:
        return [Number(data.getBigInt64(at)), 8];
      case 7:
        return [data.getFloat64(at), 8];
      case 8:
        return [0, 0];
      case 9:
        return [1, 0];
      case 10:
      case 11:
        return fail("Reserved serial type");
    }
    const length = serial % 2 === 0 ? (serial - 12) / 2 : (serial - 13) / 2;
    if (at + length > body.length) fail("Record value runs past its payload");
    const raw = body.subarray(at, at + length);
    return [serial % 2 === 0 ? raw.slice() : decoder.decode(raw), length];
  };

  const record = (body: Uint8Array): SqliteValue[] => {
    const [headerSize, headerLength] = varintIn(body, 0);
    const serials: number[] = [];
    for (let at = headerLength; at < headerSize; ) {
      const [serial, length] = varintIn(body, at);
      serials.push(serial);
      at += length;
    }
    const values: SqliteValue[] = [];
    let at = headerSize;
    for (const serial of serials) {
      const [item, length] = value(serial, body, at);
      values.push(item);
      at += length;
    }
    return values;
  };

  /** Rowid and record of every leaf cell under `root`, in key order. */
  const scan = (root: number): Array<[number, SqliteValue[]]> => {
    const out: Array<[number, SqliteValue[]]> = [];
    const visited = new Set<number>();
    const walk = (page: number) => {
      if (visited.has(page)) fail(`Page ${page} is reached twice`);
      visited.add(page);
      const start = pageOffset(page);
      const header = page === 1 ? start + 100 : start;
      const type = bytes[header];
      const cells = view.getUint16(header + 3);
      if (type === 0x05) {
        const pointers = header + 12;
        for (let i = 0; i < cells; i++) walk(view.getUint32(start + view.getUint16(pointers + i * 2)));
        walk(view.getUint32(header + 8));
        return;
      }
      if (type !== 0x0d) fail(`Page ${page} is not a table b-tree page`);
      const pointers = header + 8;
      for (let i = 0; i < cells; i++) {
        const cell = start + view.getUint16(pointers + i * 2);
        const [size, sizeLength] = varint(cell);
        const [rowid, rowidLength] = varint(cell + sizeLength);
        out.push([rowid, record(payload(cell, size, cell + sizeLength + rowidLength))]);
      }
    };
    walk(root);
    return out;
  };

  const tables = new Map<string, Table>();
  for (const [, row] of scan(1)) {
    const [type, name, , rootPage, sql] = row;
    if (type !== "table" || typeof name !== "string" || typeof rootPage !== "number" || typeof sql !== "string")
      continue;
    // Virtual tables (rootpage 0) and WITHOUT ROWID tables are not rowid b-trees.
    if (rootPage === 0 || /\)\s*WITHOUT\s+ROWID\s*;?\s*$/i.test(sql)) continue;
    const parsed = columnsOf(sql);
    tables.set(name.toLowerCase(), { name, rootPage, ...parsed });
  }

  return {
    tables: () => [...tables.values()].map((table) => table.name),
    columns: (name) => tables.get(name.toLowerCase())?.columns.slice() ?? null,
    rows: (name) => {
      const table = tables.get(name.toLowerCase()) ?? fail(`No table ${name}`);
      return scan(table.rootPage).map(([rowid, values]) => {
        const row: SqliteRow = {};
        table.columns.forEach((column, index) => {
          // An INTEGER PRIMARY KEY column is the rowid; the record stores null in its place.
          row[column] = column === table.rowidColumn ? rowid : (values[index] ?? null);
        });
        return row;
      });
    },
  };
}

function varintIn(body: Uint8Array, at: number): [number, number] {
  let value = 0;
  for (let i = 0; i < 8; i++) {
    const byte = body[at + i];
    if (byte === undefined) return fail("Truncated record header");
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return [value, i + 1];
  }
  const last = body[at + 8];
  if (last === undefined) return fail("Truncated record header");
  return [value * 256 + last, 9];
}

const CONSTRAINT = /^(CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i;

/** The column names a CREATE TABLE statement declares, and which one aliases the rowid. */
export function columnsOf(sql: string): { columns: string[]; rowidColumn: string | null } {
  const open = sql.indexOf("(");
  const close = sql.lastIndexOf(")");
  if (open < 0 || close <= open) return fail("Unreadable CREATE TABLE statement");
  const definitions: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = "";
  for (const char of sql.slice(open + 1, close)) {
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") quote = char;
    else if (char === "[") quote = "]";
    else if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === "," && depth === 0) {
      definitions.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) definitions.push(current.trim());
  const columns: string[] = [];
  let rowidColumn: string | null = null;
  for (const definition of definitions) {
    if (CONSTRAINT.test(definition)) continue;
    const match = /^("(?:[^"]|"")+"|`(?:[^`]|``)+`|\[[^\]]+\]|'(?:[^']|'')+'|[^\s(]+)\s*(.*)$/s.exec(definition);
    if (!match) continue;
    const name = unquote(match[1]!);
    columns.push(name);
    // Only a column declared exactly INTEGER (any case) and PRIMARY KEY aliases the rowid.
    if (/^INTEGER\b/i.test(match[2]!) && /\bPRIMARY\s+KEY\b/i.test(match[2]!) && !/\bDESC\b/i.test(match[2]!))
      rowidColumn = name;
  }
  return { columns, rowidColumn };
}

function unquote(name: string): string {
  const first = name[0];
  if (first === '"' || first === "`" || first === "'")
    return name
      .slice(1, -1)
      .split(first + first)
      .join(first);
  if (first === "[") return name.slice(1, -1);
  return name;
}
