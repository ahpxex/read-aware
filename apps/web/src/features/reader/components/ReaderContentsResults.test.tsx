/**
 * The book search's results: what it lists, in which order, and what it says
 * about the search itself while it runs, when it found nothing and when it
 * could not read something.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { AppError, type BookLocationHit, type Bookmark } from "@read-aware/core";
import { ScrollArea } from "@read-aware/ui";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { Annotation } from "@/features/annotations";
import type { ContentsSearchState } from "../hooks/useContentsSearch";
import type { TocEntry } from "../lib/reader-types";
import { ReaderContentsResults } from "./ReaderContentsResults";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // jsdom lays nothing out, and the list mounts only the rows in view of its
  // scroll area: every box in this window is given a height that shows them all.
  Object.defineProperty(app.window.Element.prototype, "clientHeight", { configurable: true, get: () => 2000 });
});
afterEach(() => app.cleanup());

const at = "2026-12-20T10:00:00.000Z";
const entries: TocEntry[] = ["The Road", "The Sea", "The Road Home"].map((label, index) => ({
  id: `t${index}`,
  href: `part${index}.xhtml`,
  label,
  depth: 0,
  spineIndex: index,
}));
const chapterOf = (sectionIndex: number) => entries[sectionIndex]?.label;
const hit = (id: string, sectionIndex: number, pre: string, post: string): BookLocationHit => {
  const range = { bookId: "b1", contentVersion: "v1", cfi: `epubcfi(/6/${id})` };
  return { id, sectionIndex, excerpt: { pre, match: "road", post }, location: { ...range }, range };
};
const bookmark: Bookmark = {
  id: "b1",
  bookId: "b1",
  name: "Where the road forks",
  kind: "location",
  target: { contentVersion: "v1", href: "part1.xhtml" },
  createdAt: at,
  updatedAt: at,
};
const marks: Annotation[] = [
  {
    id: "m1",
    bookId: "b1",
    type: "note",
    content: "The road again",
    text: "It was hollow underfoot.",
    cfiRange: "epubcfi(/6/2)",
    chapterHref: "part0.xhtml",
    createdAt: at,
    updatedAt: at,
  },
  {
    id: "m2",
    bookId: "b1",
    type: "highlight",
    color: "yellow",
    text: "No road leads there.",
    cfiRange: null,
    chapterHref: null,
    createdAt: at,
    updatedAt: at,
  },
];
type TextSearch = Exclude<ContentsSearchState["text"], { status: "idle" | "error" }>;
const text = (patch: Partial<TextSearch>): ContentsSearchState => ({
  pages: [],
  chapterOf,
  text: {
    status: "done",
    hits: [],
    scannedSections: 3,
    totalSections: 3,
    textStatus: "available",
    truncated: false,
    ...patch,
  },
});

async function show(props: Partial<Parameters<typeof ReaderContentsResults>[0]> = {}) {
  const asked: unknown[] = [];
  await app.render(
    <ScrollArea>
      <ReaderContentsResults
        query="road"
        entries={entries}
        matches={{ chapters: [], bookmarks: [], marks: [] }}
        search={{ pages: [], text: { status: "idle" } }}
        onChapter={(href) => asked.push(["chapter", href])}
        onBookmark={({ id }) => asked.push(["bookmark", id])}
        onMark={(cfi) => asked.push(["mark", cfi])}
        onLocation={(location) => asked.push(["location", location.cfi ?? location.href])}
        {...props}
      />
    </ScrollArea>,
  );
  return asked;
}
const rows = () => app.screen.queryAllByRole("button").map((row) => row.textContent);
const said = (words: Parameters<typeof app.screen.queryByText>[0]) => app.screen.queryByText(words) !== null;

test("every kind of match is listed under its name and count, and opens where it is", async () => {
  const hits = [hit("8", 0, "  Down the ", " he went"), hit("10", 0, "The ", " bent. "), hit("12", 1, "No ", " here")];
  const asked = await show({
    matches: { chapters: [0, 2], bookmarks: [bookmark], marks },
    search: {
      ...text({ hits }),
      pages: [
        {
          index: 41,
          sectionIndex: 1,
          label: "xlii",
          labelTruncated: false,
          linear: true,
          location: { bookId: "b1", contentVersion: "v1", href: "part1.xhtml" },
        },
      ],
    },
  });
  expect(rows()).toEqual([
    "The Road",
    "The Road Home",
    "Page xlii",
    "Where the road forks",
    "The road again“It was hollow underfoot.”",
    "“No road leads there.”",
    "Down the road he went",
    "The road bent.",
    "No road here",
  ]);
  for (const label of ["Chapters · 2", "Pages", "Bookmarks · 1", "Highlights & notes · 2", "Text · 3"])
    expect(
      said((_: string, element: Element | null) => element?.localName === "p" && element.textContent === label),
    ).toBe(true);
  for (const row of ["The Road Home", "Page xlii", "Where the road forks", /The road again/, "No road here"])
    await app.user.click(app.screen.getByRole("button", { name: row }));
  // A mark that has lost its place cannot be opened.
  const lost = app.screen.getByRole<HTMLButtonElement>("button", { name: /No road leads there/ });
  expect(lost.disabled).toBe(true);
  expect(asked).toEqual([
    ["chapter", "part2.xhtml"],
    ["location", "part1.xhtml"],
    ["bookmark", "b1"],
    ["mark", "epubcfi(/6/2)"],
    ["location", "epubcfi(/6/12)"],
  ]);
});

test("text hits stand under the chapter they are in, with how many it holds", async () => {
  await show({ search: text({ hits: [hit("8", 0, "a ", ""), hit("10", 0, "b ", ""), hit("12", 1, "c ", "")] }) });
  const heading = (name: string) => app.screen.getByText(name).parentElement!.textContent;
  expect(heading("The Road")).toBe("The Road2");
  expect(heading("The Sea")).toBe("The Sea1");
});

test("a running search says how far it is, and counts its hits only once it is done", async () => {
  const found = [hit("8", 0, "The ", " bent")];
  await show({ search: text({ status: "searching", hits: found, scannedSections: 1 }) });
  expect(said("Searching the text… 1/3")).toBe(true);
  expect(said("Text")).toBe(true);
  expect(rows()).toEqual(["The road bent"]);
  await show({ search: text({ status: "searching", totalSections: 0, scannedSections: 0 }) });
  expect(said("Searching the text…")).toBe(true);
  await show({ search: text({ hits: found }) });
  expect(said(/Searching the text/)).toBe(false);
});

test("a finished search says why it found nothing, or not everything", async () => {
  await show({ search: text({}) });
  expect(said("No matches for “road” in the text.")).toBe(true);
  await show({ search: text({ textStatus: "textless" }) });
  expect(said("This book has no searchable text — its pages may be images.")).toBe(true);
  const partly = "Some of this book’s text could not be searched.";
  await show({ search: text({ textStatus: "unsupported" }) });
  expect(said(partly)).toBe(true);
  await show({ search: text({ textStatus: "partial" }) });
  expect(said(partly)).toBe(true);
  const hits = [hit("8", 0, "The ", " bent")];
  await show({ search: text({ textStatus: "partial", hits }) });
  expect(said(partly)).toBe(true);
  await show({ search: text({ truncated: true, hits }) });
  expect(said(/200/)).toBe(true);
  await show({ search: text({ hits }) });
  expect(said(partly)).toBe(false);
  expect(said(/200/)).toBe(false);
});

test("a search that failed says so in the app's words, and keeps the hits it had", async () => {
  await show({
    search: {
      pages: [],
      text: {
        status: "error",
        error: new AppError("db/locked", "database is locked"),
        hits: [hit("8", 0, "The ", "")],
      },
    },
  });
  expect(app.screen.getByRole("alert").textContent).toContain(
    "ReadAware is busy with your library. Try again in a moment.",
  );
  expect(rows()).toEqual(["The road"]);
});

test("a group that could not be read lists what is known without counting it, and retries only where that helps", async () => {
  const asked: string[] = [];
  await show({
    matches: { chapters: [], bookmarks: [bookmark], marks: [] },
    bookmarksFailure: {
      cause: { error: new AppError("db/locked", "database is locked") },
      onRetry: () => asked.push("bookmarks"),
    },
    marksFailure: { cause: { code: "db/error" }, onRetry: () => asked.push("marks") },
  });
  expect(said("Bookmarks")).toBe(true);
  const [bookmarks, highlights] = app.screen.getAllByRole("alert");
  expect(bookmarks!.textContent).toContain("Your bookmarks couldn't be searched.");
  expect(highlights!.textContent).toContain("Your highlights and notes couldn't be searched.");
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(asked).toEqual(["bookmarks"]);
});
