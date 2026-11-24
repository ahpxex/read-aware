/**
 * Kindle's `My Clippings.txt`: every highlight, note and bookmark the device
 * recorded, appended in the order they were made. An entry is a title line
 * ("Title (Author)"), a line describing it ("- Your Highlight on page 3 |
 * Location 41-42 | Added on …", in the device's language), a blank line, the
 * passage or note, and a line of ten "=".
 *
 * Kindle keeps an edited highlight's old version and writes a note as an
 * entry of its own at the end of its passage, so a book's entries are
 * reconciled here: a highlight that a later one extends is dropped, and a
 * note joins the highlight it was written on.
 */
import { AppError } from "@read-aware/core";
import { parseKindleDate } from "./device-dates";
import { noSkips, type ImportedAnnotation, type ImportedBook, type ImportedSource } from "./imported-annotations";

const SEPARATOR = /^={10}\s*$/;

/** The words a Kindle uses for an entry's kind, in the languages it ships. */
const KINDS: Array<[kind: "bookmark" | "highlight" | "note", words: string[]]> = [
  [
    "bookmark",
    [
      "bookmark",
      "书签",
      "書籤",
      "ブックマーク",
      "lesezeichen",
      "signet",
      "marcador",
      "segnalibro",
      "bladwijzer",
      "закладка",
    ],
  ],
  [
    "highlight",
    [
      "highlight",
      "标注",
      "標註",
      "畫線",
      "划线",
      "ハイライト",
      "markierung",
      "surlignement",
      "subrayado",
      "evidenziazione",
      "destaque",
      "markering",
      "выделение",
      "выделенный",
    ],
  ],
  ["note", ["note", "笔记", "筆記", "メモ", "notiz", "nota", "notitie", "заметка"]],
];

type Entry = {
  kind: "bookmark" | "highlight" | "note";
  text: string;
  start?: number;
  end?: number;
  createdAt?: string;
  /** Order in the file, which is the order the entries were made. */
  sequence: number;
};

/** "Title (Author)": the author is the last parenthesized group, which may nest ("Name (Native Name)"). */
export function splitKindleTitle(line: string): { title: string; authors: string[] } {
  const text = line.trim();
  const close = text.at(-1);
  if (close === ")" || close === "）") {
    let depth = 0;
    for (let i = text.length - 1; i >= 0; i--) {
      const char = text[i];
      if (char === ")" || char === "）") depth++;
      else if (char === "(" || char === "（") {
        depth--;
        if (depth === 0) {
          const title = text.slice(0, i).trim();
          const author = text.slice(i + 1, -1).trim();
          if (title)
            return {
              title,
              authors: author
                .split(/\s*[;；]\s*/)
                .map((name) => name.trim())
                .filter(Boolean),
            };
          break;
        }
      }
    }
  }
  return { title: text, authors: [] };
}

function describe(line: string, sequence: number, text: string): Entry | "unrecognized" {
  if (!line.startsWith("-")) return "unrecognized";
  const parts = line
    .replace(/^-\s*/, "")
    .split("|")
    .map((part) => part.trim());
  const head = parts[0].toLowerCase();
  const kind = KINDS.find(([, words]) => words.some((word) => head.includes(word)))?.[0];
  if (!kind) return "unrecognized";
  // The place is the last number or range before the date: "page 3 |
  // Location 41-42" and "第 3 页（位置 #41-42）" both end with the location.
  const place = parts.length > 1 ? parts.slice(0, -1).join(" ") : parts[0];
  const ranges = [...place.matchAll(/(\d+)(?:\s*-\s*(\d+))?/g)];
  const last = ranges.at(-1);
  const start = last ? Number(last[1]) : undefined;
  let end = last?.[2] ? Number(last[2]) : start;
  // "1234-56" abbreviates the end's shared leading digits on some devices.
  if (start !== undefined && end !== undefined && end < start && last?.[2]) {
    const digits = String(start);
    end = Number(digits.slice(0, digits.length - last[2].length) + last[2]);
  }
  return {
    kind,
    text,
    start,
    end,
    createdAt: parts.length > 1 ? parseKindleDate(parts.at(-1)!) : undefined,
    sequence,
  };
}

/** What Kindle writes in place of a passage past the publisher's clipping limit. */
const isPlaceholder = (text: string) => /^<[^<>\n]{1,200}>$/.test(text);

const overlaps = (a: Entry, b: Entry) =>
  a.start !== undefined && b.start !== undefined && a.start <= (b.end ?? b.start) && b.start <= (a.end ?? a.start);

function reconcile(entries: Entry[]): ImportedAnnotation[] {
  const highlights = entries.filter((entry) => entry.kind === "highlight");
  // An extended highlight is a new entry; the one it grew from stays behind.
  const superseded = new Set<Entry>();
  for (const [i, older] of highlights.entries())
    for (const newer of highlights.slice(i + 1))
      if (
        older.text === newer.text ||
        (overlaps(older, newer) && (newer.text.includes(older.text) || older.text.includes(newer.text)))
      ) {
        // Keep the later entry: the one the device last wrote for that passage.
        superseded.add(older);
        break;
      }
  const kept = highlights.filter((entry) => !superseded.has(entry));
  const annotated = new Set<Entry>();
  const result: Array<ImportedAnnotation & { sequence: number }> = [];
  for (const note of entries.filter((entry) => entry.kind === "note")) {
    // A note sits at the end of the passage it was written on; the nearest
    // such highlight in the file is the one made with it. That passage may
    // since have been extended: the note still quotes what it was written on.
    const target = highlights
      .filter(
        (entry) =>
          note.start !== undefined && entry.end !== undefined && entry.start !== undefined && entry.end === note.start,
      )
      .sort((a, b) => Math.abs(a.sequence - note.sequence) - Math.abs(b.sequence - note.sequence))[0];
    if (target) annotated.add(target);
    result.push({
      kind: "note",
      body: note.text,
      ...(target ? { quote: target.text, position: target.start } : { position: note.start }),
      ...(note.createdAt || target?.createdAt ? { createdAt: target?.createdAt ?? note.createdAt } : {}),
      sequence: target?.sequence ?? note.sequence,
    });
  }
  for (const entry of kept)
    if (!annotated.has(entry))
      result.push({
        kind: "highlight",
        quote: entry.text,
        position: entry.start,
        ...(entry.createdAt ? { createdAt: entry.createdAt } : {}),
        sequence: entry.sequence,
      });
  return result
    .sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || a.sequence - b.sequence)
    .map(({ sequence: _sequence, ...annotation }) => annotation);
}

export function parseKindleClippings(text: string): ImportedSource {
  const lines = text.replace(/﻿/g, "").replace(/\r\n?/g, "\n").split("\n");
  const skipped = noSkips();
  const books = new Map<string, { book: ImportedBook; entries: Entry[] }>();
  let block: string[] = [];
  let sequence = 0,
    recognized = 0;
  const flush = () => {
    const body = block;
    block = [];
    while (body.length && !body[0].trim()) body.shift();
    if (!body.length) return;
    const [titleLine, describeLine = "", ...rest] = body;
    const content = rest.join("\n").trim();
    const entry = describe(describeLine.trim(), sequence++, content);
    if (entry === "unrecognized") {
      skipped.unrecognized++;
      return;
    }
    recognized++;
    if (entry.kind === "bookmark" || !content) {
      skipped.bookmarks++;
      return;
    }
    if (isPlaceholder(content)) {
      skipped.placeholders++;
      return;
    }
    const key = titleLine.trim();
    let book = books.get(key);
    if (!book) books.set(key, (book = { book: { ...splitKindleTitle(key), annotations: [] }, entries: [] }));
    book.entries.push(entry);
  };
  for (const line of lines) {
    if (SEPARATOR.test(line)) flush();
    else block.push(line);
  }
  flush();
  if (!recognized) throw new AppError("annotations/import-unrecognized", "No Kindle clippings in this file");
  return {
    kind: "kindle",
    skipped,
    books: [...books.values()].map(({ book, entries }) => ({ ...book, annotations: reconcile(entries) })),
  };
}

/** A clippings file is entries closed by lines of ten "=" (no other source writes one). */
export const looksLikeKindleClippings = (text: string) =>
  /^={10}\s*$/m.test(text) && /^-\s*\S.*\|/m.test(text.replace(/﻿/g, ""));
