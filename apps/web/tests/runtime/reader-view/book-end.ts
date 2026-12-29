/** The page after a book's last one: every way to it, and back off it. */
import { libraryBookRow } from "@tests/fixtures/native-rows";
import type { NativeShell } from "@tests/helpers/native-shell";
import { NOVEL_CHAPTERS, novelFile } from "./books";
import type { TestCase } from "./cases";
import { assert, equal, quiet, until } from "./checks";
import { finger, keys, mouse, onScreen } from "./input";
import { openComic } from "./pages";
import { openReader, type OpenOptions, type Reader } from "./reader";
import { readBySentence, unit } from "./units";

const MIDDLE = { x: 500, y: 350 };

const bookEnd = (reader: Reader) => reader.screen.queryByRole("region", { name: "The end of Moby-Dick" });
const button = (reader: Reader, name: string) => reader.screen.getByRole("button", { name });
/** Turned to, and not fading off: a page being left is inert, and has no role. */
const opens = (reader: Reader, what: string) =>
  until(() => assert(bookEnd(reader), `${what} did not open the end of the book`));
const leaves = (reader: Reader, what: string) =>
  until(() => assert(!bookEnd(reader), `${what} did not leave the end of the book`));

async function goToChapter(reader: Reader, chapter: keyof typeof NOVEL_CHAPTERS, requestId = 1) {
  await reader.set({ chapterNavigationRequest: { href: NOVEL_CHAPTERS[chapter].href, requestId } });
  await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS[chapter].href, "chapter"));
}

/** The store with the open book in it: coming to its end finishes it. */
function storeKeepsBook(native: NativeShell) {
  native
    .answer("library_get_book", ({ id }: { id: string }) => libraryBookRow(id, { title: "Moby-Dick" }))
    .answer("commit_events", ({ events }: { events: unknown[] }) => ({
      appended: events.length,
      applied: events.length,
    }));
}
const kept = (tests: TestCase[]): TestCase[] =>
  tests.map(({ name, run }) => ({
    name,
    run(native) {
      storeKeepsBook(native);
      return run(native);
    },
  }));

/** The novel open on its last page. */
async function atTheLastPage(options: OpenOptions = {}): Promise<Reader> {
  const reader = await openReader({ file: novelFile(), ...options });
  await goToChapter(reader, "three");
  await until(() => assert(onScreen(reader.inPage("last")), "The last page is not shown"));
  await quiet();
  assert(!bookEnd(reader), "The last page opened the end of the book by itself");
  return reader;
}

const withMotion = async (test: () => Promise<void>) => {
  document.documentElement.dataset.motion = "full";
  try {
    await test();
  } finally {
    document.documentElement.dataset.motion = "reduced";
  }
};

type Way = readonly [what: string, on: () => Promise<void>, back: () => Promise<void>];

/** Each way on opens it, on again is nothing, and the way back is the last page as it was. */
async function thereAndBack(reader: Reader, ways: readonly Way[]) {
  const place = reader.place();
  for (const [what, on, back] of ways) {
    await on();
    await opens(reader, `Turning on by ${what}`);
    // A wheel or a swipe is one gesture until its stream rests.
    await quiet();
    await on();
    await quiet();
    assert(bookEnd(reader), `Turning on from the end of the book by ${what} left it`);
    await back();
    await leaves(reader, `Turning back by ${what}`);
    await quiet();
    equal(reader.place(), place, `place after turning back by ${what}`);
  }
}

const press =
  (key: string, ...held: Parameters<typeof keys.press> extends [string, ...infer Held] ? Held : never) =>
  () =>
    keys.press(key, ...held);
const wheel = (delta: { x?: number; y?: number }) => () => mouse.wheel(MIDDLE, delta);

export const bookEndTests: TestCase[] = kept([
  {
    name: "every way of turning on from the last page opens the end of the book, and every way back returns to it",
    async run() {
      const reader = await atTheLastPage();
      await thereAndBack(reader, [
        ["the side arrows", press("ArrowRight"), press("ArrowLeft")],
        ["the vertical arrows", press("ArrowDown"), press("ArrowUp")],
        ["the page keys", press("PageDown"), press("PageUp")],
        ["the wheel", wheel({ y: 120 }), wheel({ y: -120 })],
        ["a trackpad swipe", wheel({ x: 120 }), wheel({ x: -120 })],
      ]);
      await mouse.click(button(reader, "Next page"));
      await opens(reader, "The Next page button");
      assert(!reader.screen.queryByRole("button", { name: "Next page" }), "There is a next page after the end");
      await mouse.click(button(reader, "Previous page"));
      await leaves(reader, "The Previous page button");
    },
  },
  {
    name: "a book read from right to left ends to its left",
    async run() {
      const reader = await atTheLastPage({ file: novelFile("rtl") });
      await thereAndBack(reader, [
        ["the side arrows", press("ArrowLeft"), press("ArrowRight")],
        ["the vertical arrows", press("ArrowDown"), press("ArrowUp")],
        ["a trackpad swipe", wheel({ x: -120 }), wheel({ x: 120 })],
      ]);
    },
  },
  {
    name: "turning on faster than the pages move ends on the end of the book, one page after the last",
    run: () =>
      withMotion(async () => {
        const reader = await openReader({ file: novelFile() });
        await goToChapter(reader, "two");
        for (let turn = 0; turn < 60 && !bookEnd(reader); turn++) {
          await keys.press("ArrowRight");
          await quiet(60);
        }
        await opens(reader, "Holding the right arrow");
        equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.three.href, "chapter behind the end");
        const place = reader.place();
        await quiet();
        assert(bookEnd(reader), "It left by itself");
        await keys.press("ArrowLeft");
        await leaves(reader, "The left arrow");
        await quiet();
        equal(reader.place(), place, "place after one turn back");
      }),
  },
  {
    name: "turning on and back in quick succession lands where the last turn says",
    run: () =>
      withMotion(async () => {
        const reader = await atTheLastPage();
        const place = reader.place();
        for (const pause of [0, 40, 120]) {
          for (let turn = 0; turn < 4; turn++) {
            await keys.press("ArrowRight");
            await opens(reader, "The right arrow");
            await quiet(pause);
            await keys.press("ArrowLeft");
            await leaves(reader, "The left arrow");
            await quiet(pause);
          }
          equal(reader.place(), place, "place");
          await keys.press("ArrowRight");
          await opens(reader, "The right arrow");
          await quiet();
          assert(bookEnd(reader), `Called back ${pause} ms into its fade, it left all the same`);
          await keys.press("ArrowLeft");
          await quiet();
          assert(!bookEnd(reader), "It stayed");
          equal(reader.place(), place, "place");
        }
      }),
  },
  {
    name: "a scrolled book's end takes a push of its own, and scrolling back up returns to the text",
    async run() {
      const reader = await openReader({ file: novelFile(), settings: { readingMode: "scroll" } });
      await goToChapter(reader, "two");
      // One long stream of the wheel, through the end of the chapter and into the last one.
      for (let event = 0; event < 80 && reader.told.chapters.at(-1) !== NOVEL_CHAPTERS.three.href; event++)
        await mouse.wheel(MIDDLE, { y: 400 });
      for (let event = 0; event < 12; event++) await mouse.wheel(MIDDLE, { y: 400 });
      equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.three.href, "chapter");
      await quiet();
      assert(!bookEnd(reader), "The scroll that brought the last lines took them away");

      const place = reader.place();
      const push = async (y: number) => {
        for (let event = 0; event < 3; event++) await mouse.wheel(MIDDLE, { y });
      };
      await push(120);
      await opens(reader, "A push past the last line");
      await quiet();
      await push(-120);
      await leaves(reader, "Scrolling back up");
      await quiet();
      equal(reader.place(), place, "place after scrolling back up");
      await thereAndBack(reader, [["the page keys", press("PageDown"), press("PageUp")]]);
    },
  },
  {
    name: "a comic ends as a novel does, page by page and scrolled",
    async run() {
      for (const mode of ["paginated-single", "paginated-double", "scroll"] as const) {
        const reader = await openComic({ settings: { fixedLayoutReadingMode: mode } });
        for (let turn = 0; turn < 12 && !bookEnd(reader); turn++) {
          await keys.press("PageDown");
          await quiet();
        }
        assert(bookEnd(reader), `Turning through the ${mode} comic never ended it`);
        await keys.press("PageUp");
        await leaves(reader, `PageUp in the ${mode} comic`);
        await quiet();
        await thereAndBack(reader, [["the page keys", press("PageDown"), press("PageUp")]]);
        await reader.unmount();
      }
    },
  },
  {
    name: "read by sentence, the step after the last sentence opens the end of the book, and one back rests on that sentence",
    async run() {
      const { reader } = await readBySentence();
      await until(() => unit(reader));
      await goToChapter(reader, "three");
      await keys.press("ArrowDown");
      await until(() => equal(unit(reader), 1, "sentence"));
      await keys.press("ArrowDown");
      await until(() => equal(unit(reader), 2, "sentence"));
      await quiet();
      assert(!bookEnd(reader), "The last sentence opened the end of the book by itself");
      await keys.press("ArrowDown");
      await opens(reader, "Stepping on from the last sentence");
      await keys.press("ArrowUp");
      await leaves(reader, "Stepping back");
      await quiet();
      equal(unit(reader), 2, "sentence after stepping back");
    },
  },
  {
    name: "a jump into the book leaves its end for the place jumped to",
    async run() {
      const reader = await atTheLastPage();
      await keys.press("ArrowRight");
      await opens(reader, "The right arrow");
      await goToChapter(reader, "one", 2);
      await leaves(reader, "A chapter chosen in the contents");
      await until(() => assert(onScreen(reader.inPage("opening")), "The chapter is not shown"));

      await goToChapter(reader, "three", 3);
      await keys.press("ArrowRight");
      await opens(reader, "The right arrow");
      await reader.set({ fractionNavigationRequest: { fraction: 0.3, requestId: 1 } });
      await leaves(reader, "The progress bar");

      await goToChapter(reader, "three", 4);
      await keys.press("ArrowRight");
      await opens(reader, "The right arrow");
      await keys.press("[");
      await leaves(reader, "The key for the chapter before");
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.two.href, "chapter"));
    },
  },
  {
    name: "a click on it shows the controls and hides them, and its links are not clicks on the page",
    async run() {
      const reader = await atTheLastPage();
      await keys.press("ArrowRight");
      await opens(reader, "The right arrow");
      await mouse.click({ x: 200, y: 600 });
      await until(() => assert(reader.shell.visible, "The controls did not appear"));
      await mouse.click({ x: 200, y: 600 });
      await until(() => assert(!reader.shell.visible, "The controls did not leave"));
      await mouse.click(button(reader, "Back to the shelf"));
      await until(() => equal(reader.told.closed, 1, "times the reader asked to close"));
      await quiet();
      equal(reader.shell.visible, false, "controls shown");
    },
  },
  {
    name: "the keyboard is on it when it opens, and back on the book when it is left",
    async run() {
      const reader = await atTheLastPage();
      reader.page().defaultView!.focus();
      await keys.press("ArrowRight");
      await opens(reader, "The right arrow in the book's own window");
      assert(bookEnd(reader)!.contains(document.activeElement), "The keyboard is still on the page behind");
      await keys.press("ArrowLeft");
      await leaves(reader, "The left arrow");
      await keys.press("ArrowLeft");
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.two.href, "chapter"));
    },
  },
  {
    name: "the end of one reading does not greet the next",
    async run() {
      const reader = await atTheLastPage();
      await keys.press("ArrowRight");
      await opens(reader, "The right arrow");
      await reader.endReading();
      await leaves(reader, "Closing the book");
      await reader.startReading();
      await quiet();
      assert(!bookEnd(reader), "The end of the last reading greets the next");
      await keys.press("ArrowRight");
      await opens(reader, "The right arrow");
    },
  },
]);

/** A swipe over the middle of the page, `by` pixels to the side. */
const swipe = (by: number) => () => finger.swipe({ x: 200 - by / 2, y: 500 }, { x: 200 + by / 2, y: 500 });
const pull = (by: number) => () =>
  finger.swipe({ x: 200, y: 450 - by / 2 }, { x: 200, y: 450 + by / 2 }, { steps: 10 });

export const bookEndTouchTests: TestCase[] = kept([
  {
    name: "a swipe that arrives at the last page stays there; the next opens the end of the book, and one back leaves it",
    async run() {
      const reader = await atTheLastPage();
      await swipe(200)();
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.two.href, "chapter"));
      await quiet();
      await swipe(-200)();
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.three.href, "chapter"));
      await quiet();
      assert(!bookEnd(reader), "The swipe that arrived at the last page went past it");
      await thereAndBack(reader, [["a swipe", swipe(-200), swipe(200)]]);
    },
  },
  {
    name: "a book read from right to left ends with a swipe the other way",
    async run() {
      const reader = await atTheLastPage({ file: novelFile("rtl") });
      await thereAndBack(reader, [["a swipe", swipe(200), swipe(-200)]]);
    },
  },
  {
    name: "a comic's last page is swiped off and back to",
    async run() {
      const reader = await openComic({ book: { title: "Moby-Dick" } });
      for (let turn = 0; turn < 8 && !bookEnd(reader); turn++) {
        await swipe(-200)();
        await quiet();
      }
      assert(bookEnd(reader), "Swiping through the comic never ended it");
      await swipe(200)();
      await leaves(reader, "A swipe back");
      await quiet();
      await thereAndBack(reader, [["a swipe", swipe(-200), swipe(200)]]);
    },
  },
  {
    name: "a scrolled book is pulled past its last line, and back down to it",
    async run() {
      const reader = await atTheLastPage({ settings: { readingMode: "scroll" } });
      await thereAndBack(reader, [["a pull", pull(-400), pull(400)]]);
    },
  },
  {
    name: "a tap on it shows the controls and leaves it open",
    async run() {
      const reader = await atTheLastPage();
      await swipe(-200)();
      await opens(reader, "A swipe");
      await quiet();
      await finger.tap({ x: 200, y: 60 });
      await until(() => assert(reader.shell.visible, "The controls did not appear"));
      assert(bookEnd(reader), "The tap left the end of the book");
    },
  },
]);
