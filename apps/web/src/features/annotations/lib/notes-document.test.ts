import { expect, test } from "bun:test";
import type { Highlight, Note } from "./annotation-types";
import { notesDocument, notesFilename, type NotesDocumentBook } from "./notes-document";
import type { QuestionThread } from "./question-thread";

const words = { question: (text: string) => `**Question**: ${text}`, answer: "**AI answer**:" };
const cfi = (chapter: number, paragraph: number) => `epubcfi(/6/${chapter}!/4/${paragraph},/1:0,/1:10)`;
const at = (minute: number) => `2026-12-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

function highlight(text: string, fields: Partial<Highlight> = {}): Highlight {
  return {
    id: text,
    bookId: "walden",
    type: "highlight",
    color: "yellow",
    cfiRange: cfi(2, 2),
    chapterHref: "one.xhtml",
    text,
    createdAt: at(0),
    updatedAt: at(0),
    ...fields,
  };
}

function note(text: string, content: string, fields: Partial<Note> = {}): Note {
  return {
    id: content,
    bookId: "walden",
    type: "note",
    cfiRange: cfi(2, 2),
    chapterHref: "one.xhtml",
    text,
    content,
    createdAt: at(1),
    updatedAt: at(1),
    ...fields,
  };
}

function thread(exchanges: QuestionThread["exchanges"], fields: Partial<QuestionThread> = {}): QuestionThread {
  return {
    type: "question",
    id: exchanges[0]!.question,
    bookId: "walden",
    placeKey: "chapter:one.xhtml",
    cfiRange: null,
    chapterHref: "one.xhtml",
    text: "",
    question: exchanges[0]!.question,
    answer: exchanges[0]!.answer,
    exchanges,
    count: exchanges.length,
    searchText: "",
    createdAt: at(2),
    updatedAt: at(2),
    ...fields,
  } as QuestionThread;
}

const walden = (marks: NotesDocumentBook["marks"]): NotesDocumentBook => ({
  title: "Walden",
  author: "Henry David Thoreau",
  chapters: [
    { href: "one.xhtml", label: "Economy" },
    { href: "two.xhtml", label: "Reading" },
  ],
  marks,
});
const written = (...marks: NotesDocumentBook["marks"][number][]) => notesDocument([walden(marks)], words);
/** The one quoted passage of a document. */
const quoted = (text: string) => written(highlight(text)).split("## Economy\n\n")[1]!.trimEnd();

test("a book is written chapter by chapter, its marks in the order of the text", () => {
  const document = written(
    highlight("Later in the second chapter.", { chapterHref: "two.xhtml", cfiRange: cfi(4, 12), createdAt: at(1) }),
    highlight("The second chapter's start.", { chapterHref: "two.xhtml", cfiRange: cfi(4, 2), createdAt: at(9) }),
    highlight("Simplify, simplify.", { cfiRange: cfi(2, 10) }),
  );
  expect(document).toBe(`# Walden

Henry David Thoreau

## Economy

> Simplify, simplify.

## Reading

> The second chapter's start.

> Later in the second chapter.
`);
});

test("a passage is quoted once, with its note and every question asked about it below", () => {
  const place = { cfiRange: cfi(2, 4), text: "Quiet desperation." };
  const document = written(
    thread(
      [
        { question: "Why quiet?", answer: "Because it is **unspoken**." },
        { question: "By whom?", answer: "" },
      ],
      place,
    ),
    note(place.text, "Compare with Emerson.\nAnd with chapter 2.", { cfiRange: place.cfiRange }),
    highlight(place.text, { cfiRange: place.cfiRange }),
  );
  expect(document.split("## Economy\n\n")[1]).toBe(`> Quiet desperation.

Compare with Emerson.${"  "}
And with chapter 2.

**Question**: Why quiet?

**AI answer**:

Because it is **unspoken**.

**Question**: By whom?
`);
});

test("marks of no chapter come before the chapters, where none claims them", () => {
  const document = written(highlight("Known."), highlight("Nowhere.", { chapterHref: null, cfiRange: null }));
  expect(document.indexOf("> Nowhere.")).toBeLessThan(document.indexOf("## Economy"));
  expect(document.indexOf("> Known.")).toBeGreaterThan(document.indexOf("## Economy"));
});

test("marks with no place in the text follow those that have one, oldest first", () => {
  const document = written(
    thread([{ question: "Second?", answer: "" }], { createdAt: at(5) }),
    thread([{ question: "First?", answer: "" }], { createdAt: at(3) }),
    highlight("Placed.", { createdAt: at(8) }),
  );
  const order = ["> Placed.", "First?", "Second?"].map((text) => document.indexOf(text));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(order).not.toContain(-1);
});

test("a passage keeps its paragraphs, and its words are not taken for Markdown", () => {
  expect(quoted("One.\n\nTwo.")).toBe("> One.\n>\n> Two.");
  expect(quoted("1. Not a list")).toBe("> 1\\. Not a list");
  expect(quoted("# Not a heading")).toBe("> \\# Not a heading");
  expect(quoted("a * b and `code` and <b>")).toBe("> a \\* b and \\`code\\` and \\<b>");
  expect(quoted("see [here](x) and note [12]")).toBe("> see \\[here](x) and note [12]");
  expect(quoted("the _word_ in snake_case, 3 < 4")).toBe("> the \\_word\\_ in snake_case, 3 < 4");
  expect(quoted("- and – dashes -5")).toBe("> \\- and – dashes -5");
});

test("an answer's headings go below the chapter's and code is left alone", () => {
  const answer = "# Point\n\n```sh\n# a comment\n[^1]\n```\n\n##### Deep";
  expect(written(thread([{ question: "Q", answer }]))).toContain(
    "### Point\n\n```sh\n# a comment\n[^1]\n```\n\n###### Deep",
  );
});

test("two answers' footnotes keep to themselves", () => {
  const answer = "Said.[^1]\n\n[^1]: A source";
  const document = written(
    thread([
      { question: "A", answer },
      { question: "B", answer },
    ]),
  );
  expect(document).toContain("Said.[^1-1]\n\n[^1-1]: A source");
  expect(document).toContain("Said.[^2-1]\n\n[^2-1]: A source");
});

test("several books follow one another; one without contents has no chapters", () => {
  const document = notesDocument(
    [walden([highlight("A.")]), { title: "Removed\nbook", chapters: [], marks: [highlight("B.")] }],
    words,
  );
  expect(document).toBe("# Walden\n\nHenry David Thoreau\n\n## Economy\n\n> A.\n\n# Removed book\n\n> B.\n");
});

test("the file's name is one every system takes", () => {
  expect(notesFilename("AC/DC: What? – Notes")).toBe("AC_DC_ What_ – Notes.md");
  expect(notesFilename("..hidden. ")).toBe("hidden.md");
  expect(notesFilename("  ")).toBe("notes.md");
  // File systems count a name's bytes, not its characters.
  expect(notesFilename("书".repeat(300))).toBe(`${"书".repeat(66)}.md`);
});
