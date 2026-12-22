import { NOVEL_CHAPTERS, novelFile } from "./books";
import type { TestCase } from "./cases";
import { assert, equal, quiet, until } from "./checks";
import { keys, middleOf, mouse, onScreen } from "./input";
import { MARKED_CFI } from "./marks";
import { openReader, type Reader } from "./reader";

const MIDDLE = { x: 500, y: 350 };

/** What `act` does moves the reader on (1) or back (-1), and it stays there. */
async function turns(reader: Reader, direction: 1 | -1, act: () => Promise<void>, what: string) {
  const before = reader.place();
  await act();
  await until(() => assert((reader.place() - before) * direction > 0, `${what} did not turn the page`));
}

async function stays(reader: Reader, act: () => Promise<void>, what: string) {
  const before = reader.place();
  await act();
  await quiet();
  equal(reader.place(), before, `place after ${what}`);
}

const inChapter = (reader: Reader, chapter: keyof typeof NOVEL_CHAPTERS) =>
  until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS[chapter].href, "chapter"));

export const turningTests: TestCase[] = [
  {
    name: "the arrow and page keys turn the page, in the book's window and in the page's own",
    async run() {
      const reader = await openReader({ file: novelFile() });
      for (const [next, previous] of [
        ["ArrowRight", "ArrowLeft"],
        ["ArrowDown", "ArrowUp"],
        ["PageDown", "PageUp"],
      ] as const) {
        await turns(reader, 1, () => keys.press(next), next);
        await turns(reader, -1, () => keys.press(previous), previous);
      }
      reader.page().defaultView!.focus();
      await turns(reader, 1, () => keys.press("ArrowRight"), "ArrowRight with the page focused");
    },
  },
  {
    name: "one press of a key turns one page",
    async run() {
      const reader = await openReader({ file: novelFile() });
      const start = reader.place();
      await turns(reader, 1, () => keys.press("ArrowRight"), "ArrowRight");
      await quiet();
      await turns(reader, -1, () => keys.press("ArrowLeft"), "ArrowLeft");
      await quiet();
      equal(reader.place(), start, "place after one page on and one back");
    },
  },
  {
    name: "the buttons at a single page's edges turn it, and a spread has none",
    async run() {
      const reader = await openReader({ file: novelFile() });
      await turns(reader, 1, () => mouse.click(reader.screen.getByRole("button", { name: "Next page" })), "Next page");
      await turns(
        reader,
        -1,
        () => mouse.click(reader.screen.getByRole("button", { name: "Previous page" })),
        "Previous page",
      );
      await reader.set({ readerSettings: { ...reader.settings, readingMode: "paginated-double" } });
      await until(() => equal(reader.told.ready, 2, "times the book was announced ready"));
      assert(!reader.screen.queryByRole("button", { name: "Next page" }), "A spread has a Next page button");
    },
  },
  {
    name: "the bracket keys go to the next chapter and the one before",
    async run() {
      const reader = await openReader({ file: novelFile() });
      await keys.press("]");
      await inChapter(reader, "two");
      await keys.press("]");
      await inChapter(reader, "three");
      await keys.press("[");
      await inChapter(reader, "two");
    },
  },
  {
    name: "after a jump, Alt with the arrows goes back to the page it left and forward again",
    async run() {
      const reader = await openReader({ file: novelFile() });
      await turns(reader, 1, () => keys.press("ArrowRight"), "ArrowRight");
      const left = reader.place();
      await keys.press("]");
      await inChapter(reader, "two");
      const jumped = reader.place();
      await keys.press("ArrowLeft", "alt");
      await until(() => equal(reader.place(), left, "place after going back"));
      await keys.press("ArrowRight", "alt");
      await until(() => equal(reader.place(), jumped, "place after going forward"));
    },
  },
  {
    name: "Space shows the controls and leaves the page where it is",
    async run() {
      const reader = await openReader({ file: novelFile() });
      await stays(reader, () => keys.press(" "), "Space");
      equal(reader.shell.visible, true, "controls shown");
    },
  },
  {
    name: "a wheel turns one page a gesture, down the axis it is pushed",
    async run() {
      const reader = await openReader({ file: novelFile() });
      const start = reader.place();
      await turns(reader, 1, () => mouse.wheel(MIDDLE, { y: 120 }), "a wheel notch down");
      await quiet();
      await turns(reader, -1, () => mouse.wheel(MIDDLE, { y: -120 }), "a wheel notch up");
      await quiet();
      await turns(reader, 1, () => mouse.wheel(MIDDLE, { x: 120 }), "a swipe to the side");
      await quiet();
      await turns(reader, -1, () => mouse.wheel(MIDDLE, { x: -120 }), "a swipe back");
      equal(reader.place(), start, "place after as many turns back as on");
    },
  },
  {
    name: "a nudge of the wheel, and a trackpad pinch, turn nothing",
    async run() {
      const reader = await openReader({ file: novelFile() });
      await stays(reader, () => mouse.wheel(MIDDLE, { y: 20 }), "a nudge");
      await stays(reader, () => mouse.wheel(MIDDLE, { y: 200, ctrl: true }), "a pinch");
    },
  },
  {
    name: "turning the page puts the controls away",
    async run() {
      const reader = await openReader({ file: novelFile() });
      await reader.shell.show(true);
      await turns(reader, 1, () => keys.press("ArrowRight"), "ArrowRight");
      await until(() => equal(reader.shell.visible, false, "controls shown"));
    },
  },
  {
    name: "a chapter chosen in the contents opens there",
    async run() {
      const reader = await openReader({ file: novelFile() });
      await reader.set({ chapterNavigationRequest: { href: NOVEL_CHAPTERS.two.href, requestId: 1 } });
      await inChapter(reader, "two");
      assert(onScreen(reader.inPage("two-p1")), "The chapter's first page is not shown");
      // The same chapter again, from further on.
      await turns(reader, 1, () => keys.press("ArrowRight"), "ArrowRight");
      await reader.set({ chapterNavigationRequest: { href: NOVEL_CHAPTERS.two.href, requestId: 2 } });
      await until(() => assert(onScreen(reader.inPage("two-p1")), "Choosing the chapter again did not go there"));
    },
  },
  {
    name: "a highlight chosen in the notes opens at its passage",
    async run() {
      const reader = await openReader({ file: novelFile() });
      await keys.press("]");
      await inChapter(reader, "two");
      await reader.set({ annotationNavigationRequest: { cfiRange: MARKED_CFI, requestId: 1 } });
      await inChapter(reader, "one");
      assert(onScreen(reader.inPage("opening")), "The passage is not shown");
    },
  },
  {
    name: "a place that is not in the book is said so, and reading goes on from the page",
    async run() {
      const reader = await openReader({ file: novelFile() });
      const place = reader.place();
      await reader.set({ chapterNavigationRequest: { href: "OPS/nowhere.xhtml", requestId: 1 } });
      await reader.screen.findByRole("heading", { name: "Could not go to that location" });
      await mouse.click(reader.screen.getByRole("button", { name: "Continue reading" }));
      await until(() =>
        assert(!reader.screen.queryByRole("heading", { name: "Could not go to that location" }), "The failure stays"),
      );
      equal(reader.place(), place, "place");
      await turns(reader, 1, () => keys.press("ArrowRight"), "ArrowRight");
    },
  },
  {
    name: "dragging the progress bar moves the page and keeps the controls it was dragged from",
    async run() {
      const reader = await openReader({ file: novelFile() });
      await reader.shell.show(true);
      await reader.set({ fractionNavigationRequest: { fraction: 0.8, requestId: 1 } });
      await until(() => assert(Math.abs(reader.place() - 0.8) < 0.15, `At ${reader.place()}, not 0.8`));
      await quiet();
      equal(reader.shell.visible, true, "controls shown");
      // The page turned after it is an ordinary turn again.
      await turns(reader, -1, () => keys.press("ArrowLeft"), "ArrowLeft");
      await until(() => equal(reader.shell.visible, false, "controls shown after a turn"));
    },
  },
  {
    name: "a place taken from another device is shown and not recorded as read here",
    async run() {
      const first = await openReader({ file: novelFile() });
      await keys.press("]");
      await inChapter(first, "two");
      const elsewhere = first.told.progress.at(-1)!;
      const place = first.place();
      await first.unmount();

      const reader = await openReader({
        file: novelFile(),
        // Asked of a reader that is gone: this one was not there to be moved.
        props: { positionRestoreRequest: { progress: elsewhere, requestId: 1 } },
      });
      await quiet();
      assert(reader.place() < place, "A request made before the reader mounted moved it");
      await reader.set({ positionRestoreRequest: { progress: elsewhere, requestId: 2 } });
      await until(() => equal(reader.place(), place, "place"));
      equal(reader.told.progress, [], "recorded places");
      await turns(reader, 1, () => keys.press("ArrowRight"), "ArrowRight");
      assert(reader.told.progress.length > 0, "The next page was not recorded");
    },
  },
  {
    name: "in a scrolled book the wheel scrolls, a long scroll puts the controls away and pushing past the end changes chapter",
    async run() {
      const reader = await openReader({ file: novelFile(), settings: { readingMode: "scroll" } });
      await reader.shell.show(true);
      await mouse.wheel(MIDDLE, { y: 40 });
      await quiet();
      equal(reader.shell.visible, true, "controls shown after a nudge");
      await mouse.wheel(MIDDLE, { y: 120 });
      await until(() => equal(reader.shell.visible, false, "controls shown after a scroll"));
      equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.one.href, "chapter");

      await reader.set({ chapterNavigationRequest: { href: NOVEL_CHAPTERS.three.href, requestId: 1 } });
      await inChapter(reader, "three");
      for (let push = 0; push < 3; push++) await mouse.wheel(MIDDLE, { y: -120 });
      await inChapter(reader, "two");
    },
  },
  {
    name: "moving over the page, typing and turning count as reading",
    async run() {
      const reader = await openReader({ file: novelFile() });
      const page = middleOf(reader.inPage("one-p1"));
      for (const [what, act] of [
        ["moving the pointer", () => mouse.move({ x: page.x + 3, y: page.y })],
        ["scrolling", () => mouse.wheel(page, { y: 5 })],
        [
          "a key",
          () => {
            reader.page().defaultView!.focus();
            return keys.press("q");
          },
        ],
      ] as const) {
        const before = reader.told.activity;
        await act();
        await until(() => assert(reader.told.activity > before, `${what} did not count as reading`));
      }
    },
  },
];
