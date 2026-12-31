/**
 * Highlights, notes and the questions asked about books, written out as one
 * Markdown document to keep, edit or bring into another notes app: a heading
 * per book, one per chapter in reading order, and the marks where they stand
 * in the text. A passage is quoted once, with everything written and asked
 * about it below.
 */
import { compareCfiStarts } from "@/features/library";
import { groupMarksByChapter, type ChapterAnchor } from "@/features/reader/runtime";
import type { Mark } from "./marks-by-book";

export type NotesDocumentBook = {
  title: string;
  author?: string | null;
  /** The book's chapters in reading order; without any, its marks follow the title. */
  chapters: readonly ChapterAnchor[];
  marks: readonly Mark[];
};

/** The document's own words, in the reader's language. */
export type NotesDocumentWords = {
  question: (text: string) => string;
  /** Stands above an answer, which the reader did not write. */
  answer: string;
};

export function notesDocument(books: readonly NotesDocumentBook[], words: NotesDocumentWords): string {
  const footnotes = { next: 1 };
  const blocks = books.flatMap((book) => bookBlocks(book, words, footnotes));
  return `${blocks.join("\n\n")}\n`;
}

/** A name of at most 255 bytes is one every file system takes; this leaves room for a "(1)" and the like. */
const NAME_BYTES = 200;

/** A file name every system takes, from titles that may hold anything. */
export function notesFilename(name: string): string {
  const encoder = new TextEncoder();
  let safe = "";
  let bytes = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
    name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/gu, "_").trim(),
  )) {
    bytes += encoder.encode(segment).length;
    if (bytes > NAME_BYTES) break;
    safe += segment;
  }
  return `${safe.replace(/^\.+|[. ]+$/gu, "") || "notes"}.md`;
}

function bookBlocks(book: NotesDocumentBook, words: NotesDocumentWords, footnotes: { next: number }): string[] {
  const blocks = [`# ${line(book.title)}`];
  if (book.author) blocks.push(line(book.author));
  const groups = groupMarksByChapter(
    book.marks.map((mark) =>
      mark.type === "question" ? { kind: "question", thread: mark } : { kind: "annotation", annotation: mark },
    ),
    book.chapters,
  ).map(({ label, items }) => ({
    label,
    marks: items.flatMap((item): Mark[] =>
      item.kind === "question" ? [item.thread] : item.kind === "annotation" ? [item.annotation] : [],
    ),
  }));
  // Marks of no chapter come first: after a chapter they would read as its own.
  for (const group of [...groups.filter(({ label }) => !label), ...groups.filter(({ label }) => label)]) {
    if (group.label) blocks.push(`## ${line(group.label)}`);
    for (const passage of byPassage(inTextOrder(group.marks))) {
      const [first] = passage;
      if (first!.text.trim()) blocks.push(quote(first!.text));
      for (const mark of passage) blocks.push(...markBlocks(mark, words, footnotes));
    }
  }
  return blocks;
}

/** What a mark says beyond its passage. */
function markBlocks(mark: Mark, words: NotesDocumentWords, footnotes: { next: number }): string[] {
  if (mark.type === "highlight") return [];
  if (mark.type === "note") return mark.content.trim() ? [typed(mark.content)] : [];
  return mark.exchanges.flatMap(({ question, answer }) => [
    ...(question ? [words.question(typed(question))] : []),
    ...(answer ? [words.answer, nested(answer, `${footnotes.next++}-`)] : []),
  ]);
}

/** Marks in the order of the text; those with no place in it (a chapter's questions) after them, oldest first. */
function inTextOrder(marks: readonly Mark[]): Mark[] {
  const byTime = [...marks].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const placed = byTime.filter(({ cfiRange }) => cfiRange && compareCfiStarts(cfiRange, cfiRange) !== null);
  const rest = byTime.filter((mark) => !placed.includes(mark));
  return [...placed.sort((a, b) => compareCfiStarts(a.cfiRange!, b.cfiRange!) ?? 0), ...rest];
}

/** Marks on the very same passage, together: a highlight, the note on it and what was asked about it. */
function byPassage(marks: readonly Mark[]): Mark[][] {
  const passages = new Map<string, Mark[]>();
  for (const mark of marks) {
    const key = mark.cfiRange ? `${mark.cfiRange}\n${mark.text.trim()}` : mark.id;
    const same = passages.get(key);
    if (same) same.push(mark);
    else passages.set(key, [mark]);
  }
  return [...passages.values()];
}

/** The reader's own text, Markdown or not, its line breaks kept as typed. */
const typed = (text: string) => nested(text.trim().replace(/(\S)\n(?=\S)/gu, "$1  \n"));

/** Text on one line, for a heading. */
const line = (text: string) => literal(text.replace(/\s+/gu, " ").trim());

/** A passage of the book, its words as printed. */
const quote = (text: string) =>
  text
    .trim()
    .split(/\s*\n\s*/u)
    .map((paragraph) => `> ${literal(paragraph)}`)
    .join("\n>\n");

const WORD_END = /[\p{L}\p{N}]$/u;
const WORD_START = /^[\p{L}\p{N}]/u;

/** Words from a book, with what Markdown would take for its own escaped, and nothing more: the file is read as text too. */
function literal(text: string): string {
  return text
    .replace(/[\\`*]/gu, "\\$&")
    .replace(/_/gu, (mark, at: number, whole: string) =>
      // Inside a word it is only itself.
      WORD_END.test(whole.slice(0, at)) && WORD_START.test(whole.slice(at + 1)) ? mark : `\\${mark}`,
    )
    .replace(/<(?=[a-z/!?])/giu, "\\<")
    .replace(/\[(?=[[^]|[^\]]*\][(:])/gu, "\\[")
    .replace(/^(#{1,6}(?=\s)|>|[-+](?=\s)|[-=]{3,}$)/u, "\\$1")
    .replace(/^(\d{1,9})([.)])(?=\s)/u, "$1\\$2");
}

/**
 * Markdown somebody else wrote (a note, an answer), under a chapter: its
 * headings go below the chapter's, and its footnotes keep to themselves
 * (`footnotes` parts one answer's from another's). Code is left as it is.
 */
function nested(markdown: string, footnotes = ""): string {
  let fence: string | null = null;
  return markdown
    .split("\n")
    .map((row) => {
      const mark = /^ {0,3}(`{3,}|~{3,})/u.exec(row)?.[1];
      if (fence) {
        if (mark && mark[0] === fence[0] && mark.length >= fence.length && row.trim() === mark) fence = null;
        return row;
      }
      if (mark) {
        fence = mark;
        return row;
      }
      const heading = row.replace(/^ {0,3}(#{1,6})(?=\s)/u, (_, hashes: string) =>
        "#".repeat(Math.min(6, hashes.length + 2)),
      );
      return footnotes ? heading.replace(/\[\^([^\]\s]+)\]/gu, `[^${footnotes}$1]`) : heading;
    })
    .join("\n");
}
