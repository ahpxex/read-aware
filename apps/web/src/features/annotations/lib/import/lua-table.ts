/**
 * Reads the Lua table literal KOReader writes as a book's sidecar
 * (`metadata.<ext>.lua`, serialized by KOReader's `dump.lua`): a `return`
 * of nested tables of strings, numbers and booleans. This is a data parser,
 * never an evaluator: anything beyond a literal (a call, an operator, a
 * variable) is refused.
 *
 * Lua strings are bytes, so the parser runs over bytes: `%q` writes a
 * newline as a backslash before a real newline and control bytes as `\ddd`,
 * and the bytes of a string are decoded as UTF-8 once it is complete.
 */
export type LuaValue = string | number | boolean | LuaTable;
/** Keys are strings or numbers (an array's index); `nil` values are absent. */
export type LuaTable = Map<string | number, LuaValue>;

export class LuaSyntaxError extends Error {
  constructor(readonly offset: number) {
    super(`Not a Lua table literal (at byte ${offset})`);
    this.name = "LuaSyntaxError";
  }
}

const MAX_DEPTH = 64;
const decoder = new TextDecoder("utf-8");

const isSpace = (b: number) => b === 0x20 || (b >= 0x09 && b <= 0x0d);
const isDigit = (b: number) => b >= 0x30 && b <= 0x39;
const isNameStart = (b: number) => (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || b === 0x5f;
const isName = (b: number) => isNameStart(b) || isDigit(b);
const isHex = (b: number) => isDigit(b) || (b >= 0x41 && b <= 0x46) || (b >= 0x61 && b <= 0x66);

export function parseLuaTable(bytes: Uint8Array): LuaTable {
  let at = 0;
  const fail = (): never => {
    throw new LuaSyntaxError(at);
  };
  const peek = (offset = 0) => (at + offset < bytes.length ? bytes[at + offset] : -1);

  /** `[[...]]` or `[==[...]==]` at `at`; returns its level, or -1 when this is not one. */
  const longBracket = () => {
    if (peek() !== 0x5b) return -1;
    let level = 0;
    while (peek(1 + level) === 0x3d) level++;
    return peek(1 + level) === 0x5b ? level : -1;
  };
  const readLong = (level: number): Uint8Array => {
    at += level + 2;
    // A newline right after the opening bracket is not part of the string.
    if (peek() === 0x0d) at++;
    if (peek() === 0x0a) at++;
    const start = at;
    for (; at < bytes.length; at++) {
      if (bytes[at] !== 0x5d) continue;
      let close = 1;
      while (close <= level && bytes[at + close] === 0x3d) close++;
      if (close === level + 1 && bytes[at + close] === 0x5d) {
        const content = bytes.subarray(start, at);
        at += level + 2;
        return content;
      }
    }
    return fail();
  };
  const skip = () => {
    for (;;) {
      while (isSpace(peek())) at++;
      if (peek() === 0x2d && peek(1) === 0x2d) {
        at += 2;
        const level = longBracket();
        if (level >= 0) readLong(level);
        else while (at < bytes.length && bytes[at] !== 0x0a) at++;
        continue;
      }
      return;
    }
  };

  const readString = (quote: number): string => {
    at++;
    const out: number[] = [];
    for (;;) {
      const b = peek();
      if (b === -1 || b === 0x0a) fail();
      at++;
      if (b === quote) break;
      if (b !== 0x5c) {
        out.push(b);
        continue;
      }
      const e = peek();
      at++;
      switch (e) {
        case 0x6e:
          out.push(0x0a);
          break; // \n
        case 0x74:
          out.push(0x09);
          break; // \t
        case 0x72:
          out.push(0x0d);
          break; // \r
        case 0x61:
          out.push(0x07);
          break; // \a
        case 0x62:
          out.push(0x08);
          break; // \b
        case 0x66:
          out.push(0x0c);
          break; // \f
        case 0x76:
          out.push(0x0b);
          break; // \v
        case 0x5c:
        case 0x22:
        case 0x27:
          out.push(e);
          break;
        case 0x0a: // backslash-newline: %q's newline
          out.push(0x0a);
          if (peek() === 0x0d) at++;
          break;
        case 0x0d:
          out.push(0x0a);
          if (peek() === 0x0a) at++;
          break;
        case 0x78: {
          // \xXX
          if (!isHex(peek()) || !isHex(peek(1))) fail();
          out.push(parseInt(String.fromCharCode(bytes[at], bytes[at + 1]), 16));
          at += 2;
          break;
        }
        case 0x7a: // \z skips the following whitespace
          while (isSpace(peek())) at++;
          break;
        case 0x75: {
          // \u{XXX}
          if (peek() !== 0x7b) fail();
          at++;
          let hex = "";
          while (isHex(peek()) && hex.length < 8) hex += String.fromCharCode(bytes[at++]);
          if (peek() !== 0x7d || !hex) fail();
          at++;
          const code = parseInt(hex, 16);
          if (code > 0x10ffff) fail();
          out.push(...new TextEncoder().encode(String.fromCodePoint(code)));
          break;
        }
        default: {
          if (!isDigit(e)) fail();
          let value = e - 0x30;
          for (let n = 0; n < 2 && isDigit(peek()); n++) value = value * 10 + (bytes[at++] - 0x30);
          if (value > 255) fail();
          out.push(value);
        }
      }
    }
    return decoder.decode(new Uint8Array(out));
  };

  const readNumber = (): number => {
    const start = at;
    if (peek() === 0x2d) at++;
    if (peek() === 0x30 && (peek(1) === 0x78 || peek(1) === 0x58)) {
      at += 2;
      while (isHex(peek())) at++;
    } else {
      while (isDigit(peek()) || peek() === 0x2e) at++;
      if (peek() === 0x65 || peek() === 0x45) {
        at++;
        if (peek() === 0x2b || peek() === 0x2d) at++;
        while (isDigit(peek())) at++;
      }
    }
    const text = String.fromCharCode(...bytes.subarray(start, at));
    const negative = text.startsWith("-");
    const body = negative ? text.slice(1) : text;
    const value = /^0[xX]/.test(body) ? parseInt(body, 16) : Number(body);
    if (!body || !Number.isFinite(value)) fail();
    return negative ? -value : value;
  };

  const readName = () => {
    const start = at;
    while (isName(peek())) at++;
    return String.fromCharCode(...bytes.subarray(start, at));
  };

  const readValue = (depth: number): LuaValue | null => {
    skip();
    const b = peek();
    if (b === 0x7b) return readTable(depth + 1);
    if (b === 0x22 || b === 0x27) return readString(b);
    if (longBracket() >= 0) return decoder.decode(readLong(longBracket()));
    // `dump.lua` writes a non-finite number as `tostring` spells it, which
    // Lua itself reads back as an undefined name: nothing.
    if (b === 0x2d && isNameStart(peek(1))) {
      at++;
      if (["inf", "nan"].includes(readName())) return null;
      return fail();
    }
    if (isDigit(b) || b === 0x2d || (b === 0x2e && isDigit(peek(1)))) return readNumber();
    if (isNameStart(b)) {
      const name = readName();
      if (name === "true") return true;
      if (name === "false") return false;
      if (name === "nil" || name === "inf" || name === "nan") return null;
    }
    return fail();
  };

  const readTable = (depth: number): LuaTable => {
    if (depth > MAX_DEPTH) fail();
    at++; // {
    const table: LuaTable = new Map();
    let index = 1;
    for (;;) {
      skip();
      if (peek() === 0x7d) {
        at++;
        return table;
      }
      let key: string | number | undefined;
      if (peek() === 0x5b && longBracket() < 0) {
        at++;
        const value = readValue(depth);
        skip();
        if (peek() !== 0x5d || (typeof value !== "string" && typeof value !== "number")) fail();
        at++;
        key = value as string | number;
        skip();
        if (peek() !== 0x3d) fail();
        at++;
      } else if (isNameStart(peek())) {
        const mark = at;
        const name = readName();
        skip();
        if (peek() === 0x3d && peek(1) !== 0x3d) {
          at++;
          key = name;
        } else at = mark;
      }
      const value = readValue(depth);
      if (key === undefined) key = index++;
      if (value !== null) table.set(key, value);
      skip();
      if (peek() === 0x2c || peek() === 0x3b) at++;
      else if (peek() !== 0x7d) fail();
    }
  };

  skip();
  if (bytes.subarray(at, at + 6).every((b, i) => b === "return".charCodeAt(i)) && !isName(peek(6))) at += 6;
  skip();
  if (peek() !== 0x7b) fail();
  const root = readTable(0);
  skip();
  if (at !== bytes.length) fail();
  return root;
}

/** A table's array part: values at 1, 2, 3, … in order. */
export function luaArray(table: LuaValue | undefined): LuaValue[] {
  if (!(table instanceof Map)) return [];
  const values: LuaValue[] = [];
  for (let index = 1; table.has(index); index++) values.push(table.get(index)!);
  return values;
}

export const luaString = (value: LuaValue | undefined) => (typeof value === "string" ? value : undefined);
export const luaTable = (value: LuaValue | undefined) => (value instanceof Map ? value : undefined);
