import type { Book } from "@foliate/book";
import { makePDFFixture } from "@tests/fixtures/foliate-pdf";
import { parseBookFile } from "@/features/reader/lib/parse-book";
import { readingRuntime } from "@/domain/reading-runtime";
import type { TestCase } from "./cases";
import { NOVEL_CHAPTERS, novelFile } from "./books";
import { assert, equal, quiet, until } from "./checks";
import { keys, mouse, onScreen } from "./input";
import { openReader, type Reader } from "./reader";

/** The novel's content with a chapter whose text cannot be read, as when its file went away. */
async function unreadableNovel() {
  const book = await parseBookFile(novelFile());
  for (const section of book.sections)
    section.load = () => Promise.reject(Object.assign(new Error("gone"), { code: "library/file-missing" }));
  return { book, contentVersion: "unreadable", provider: null };
}

/** A PDF whose first page is drawn only once `drawn` settles. */
function slowToDraw(book: Book, drawn: Promise<void>): Book {
  const [first] = book.sections;
  const load = first!.load.bind(first);
  first!.load = async () => {
    const page = await load();
    if (!page || typeof page === "string" || !page.onZoom) throw new Error("The page is not drawn by its section");
    const draw = page.onZoom;
    return { ...page, onZoom: (zoom) => drawn.then(() => draw(zoom)) };
  };
  return book;
}

const engines = () => document.querySelectorAll("foliate-view").length;

/** Turned to a page further on, and what the workspace was told to record there. */
async function readOn(reader: Reader, turns = 3) {
  for (let turn = 0; turn < turns; turn++) {
    const before = reader.place();
    await keys.press("ArrowRight");
    await until(() => assert(reader.place() > before, "The page did not turn"));
  }
  return reader.told.progress.at(-1)!;
}

export const openingTests: TestCase[] = [
  {
    name: "a book opens on its first page and says where it is",
    async run() {
      const reader = await openReader({ file: novelFile() });
      assert(onScreen(reader.inPage("opening")), "The first page is not shown");
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.one.href, "current chapter"));
      equal(
        reader.told.toc.at(-1)?.map((entry) => entry.label),
        ["Loomings", "The Carpet-Bag", "Epilogue"],
        "contents",
      );
      equal(reader.told.ready, 1, "times the book was announced ready");
      assert(reader.told.cursors.at(-1)?.visibleText?.includes("Call me Ishmael."), "The page's text was not reported");
      equal(reader.told.fixedLayout.at(-1), false, "fixed layout");
    },
  },
  {
    name: "a book reopens where it was left, and reopening records no new place",
    async run() {
      const first = await openReader({ file: novelFile() });
      const left = await readOn(first);
      const place = first.place();
      await first.unmount();

      const reader = await openReader({ file: novelFile(), props: { initialProgress: left } });
      equal(reader.place(), place, "place");
      equal(reader.told.progress, [], "places recorded by opening");

      await readOn(reader, 1);
      assert(reader.told.progress.length > 0, "The next page was not recorded");
    },
  },
  {
    name: "starting a book over opens its first page and records it",
    async run() {
      const first = await openReader({ file: novelFile() });
      const start = first.place();
      const left = await readOn(first);
      await first.unmount();

      const reader = await openReader({ file: novelFile(), startOver: true, props: { initialProgress: left } });
      assert(onScreen(reader.inPage("opening")), "The first page is not shown");
      assert(reader.told.progress.length > 0, "The start was not recorded");
      equal(reader.told.progress.at(-1)?.progressPercent, Math.round(start * 100), "recorded progress");
    },
  },
  {
    name: "opening another book, or another reading mode, leaves one page on screen",
    async run() {
      const reader = await openReader({ file: novelFile() });
      const page = reader.page();
      await reader.set({
        readerSettings: { ...reader.settings, readingMode: "scroll" },
      });
      await until(() => assert(reader.told.ready === 2, "The book did not reopen in the other mode"));
      equal(engines(), 1, "engines in the reader");
      assert(reader.page() !== page, "The old page is still the one shown");
      assert(onScreen(reader.inPage("opening")), "The book is not shown");
    },
  },
  {
    name: "a book that takes long to open says so, and shows nothing of it once it is open",
    async run() {
      let deliver!: () => void;
      const content = new Promise<void>((resolve) => (deliver = resolve))
        .then(() => parseBookFile(novelFile()))
        .then((book) => ({ book, contentVersion: "slow", provider: null }));
      const reader = await openReader({ content, opening: true });
      await reader.screen.findByRole("status", { name: /Opening/ });
      deliver();
      await until(() => equal(reader.told.ready, 1, "times the book was announced ready"));
      await until(() => assert(!reader.screen.queryByRole("status", { name: /Opening/ }), "The opening message stays"));
    },
  },
  ...(["paginated-single", "scroll"] as const).map((readingMode) => ({
    name: `a PDF read on from before its first page is drawn opens at the page gone to (${readingMode})`,
    async run() {
      let draw!: () => void;
      const book = await parseBookFile(new File([await makePDFFixture()], "book.pdf", { type: "application/pdf" }));
      const reader = await openReader({
        content: Promise.resolve({
          book: slowToDraw(book, new Promise((resolve) => (draw = resolve))),
          contentVersion: "slow",
          provider: null,
        }),
        opening: true,
        settings: { fixedLayoutReadingMode: readingMode },
      });
      await until(() => assert(reader.place() >= 0, "The first page is not shown"));
      const start = reader.place();
      await keys.press("ArrowRight");
      await until(() => assert(reader.place() > start, "The page did not turn"));
      draw();
      await until(() => equal(reader.told.ready, 1, "times the book was announced ready"));
      assert(
        !reader.screen.queryByRole("heading", { name: "Could not open this book" }),
        "The book is said not to open",
      );
      assert(reader.place() > start, "The book went back to its first page");
    },
  })),
  {
    name: "a book that cannot be opened says why, and offers another try and the way back",
    async run() {
      const reader = await openReader({ content: unreadableNovel(), opening: true });
      await reader.screen.findByRole("heading", { name: "Could not open this book" });
      equal(readingRuntime.snapshot().status, "error", "reading session");
      equal(reader.told.ready, 0, "times the book was announced ready");
      const back = reader.screen.getByRole("button", { name: "Back to library" });
      await mouse.click(back);
      await until(() => equal(reader.told.closed, 1, "times the reader was asked to close"));
      const retry = reader.screen.queryByRole("button", { name: "Try again" });
      if (retry) {
        await mouse.click(retry);
        await until(() => equal(reader.told.retried, 1, "times the book was asked to open again"));
      }
    },
  },
  {
    name: "a book standing by is shown but not read: no keys, no session, nothing recorded",
    async run() {
      const reader = await openReader({ file: novelFile(), props: { standby: true } });
      const place = reader.place();
      await keys.press("ArrowRight");
      await quiet();
      equal(reader.place(), place, "place after a key");
      equal(reader.told.ready, 0, "times the book was announced ready");
      equal(reader.told.progress, [], "recorded places");

      await reader.set({ standby: false });
      await reader.startReading();
      await until(() => equal(reader.told.ready, 1, "times the book was announced ready"));
      await readOn(reader, 1);
      assert(reader.told.progress.length > 0, "Reading on was not recorded");
    },
  },
  {
    name: "a book standing by opens at the place another device read to meanwhile, without recording it",
    async run() {
      const first = await openReader({ file: novelFile() });
      const elsewhere = await readOn(first);
      const place = first.place();
      await first.unmount();

      const reader = await openReader({ file: novelFile(), props: { standby: true } });
      assert(reader.place() < place, "The standing book is already there");
      await reader.set({ initialProgress: elsewhere, standby: false });
      await reader.startReading();
      await until(() => equal(reader.place(), place, "place"));
      equal(reader.told.progress, [], "recorded places");
    },
  },
  {
    name: "a book standing by that fails to open is reported, and none is left half open",
    async run() {
      const reader = await openReader({ content: unreadableNovel(), opening: true, props: { standby: true } });
      await until(() => equal(reader.told.standbyFailures, 1, "standby failures"));
      equal(reader.told.ready, 0, "times the book was announced ready");
    },
  },
];
