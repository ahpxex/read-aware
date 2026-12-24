/** Books laid out page by page: a comic, and a PDF with text. */
import { onAppEvent } from "@/platform/app-events";
import { getFixedLayoutViews, saveFixedLayoutZoom } from "@/domain/reading-zoom";
import { createScrollMotion } from "@/features/reader/lib/scroll-motion";
import { makePDFFixture } from "@tests/fixtures/foliate-pdf";
import { comicFile, novelFile } from "./books";
import type { TestCase } from "./cases";
import { assert, equal, quiet, until } from "./checks";
import { keys, mouse } from "./input";
import { openReader, type OpenOptions, type Reader } from "./reader";
import { tapZones } from "./touching";

const MIDDLE = { x: 500, y: 350 };

// The library knows a comic by its format, and it takes a comic's reading mode for one.
export const openComic = async (options: OpenOptions = {}) =>
  openReader({ file: await comicFile(), ...options, book: { format: "cbz", ...options.book } });

/** Where the page being read stands in the window. */
export function sheet(reader: Reader): DOMRect {
  const frame = reader.page().defaultView?.frameElement;
  assert(frame, "The page has no frame");
  return frame.getBoundingClientRect();
}

const remembered = (reader: Reader) => getFixedLayoutViews()[reader.bookId];

/** The page grown (or shrunk) to `factor` of the size `fit` it had at the fit. */
export async function sized(reader: Reader, fit: DOMRect, factor: number) {
  await until(() => {
    const now = sheet(reader).width / fit.width;
    assert(Math.abs(now - factor) < 0.02, `The page is at ${now.toFixed(2)} of the fit, not ${factor}`);
  });
}

async function zoomedTo(reader: Reader, fit: DOMRect, factor: number) {
  saveFixedLayoutZoom(reader.bookId, { fit: "auto", factor }, "user");
  await sized(reader, fit, factor);
}

/** The top left corner of the page, once it holds still. */
async function resting(reader: Reader): Promise<{ left: number; top: number }> {
  let before = sheet(reader);
  await until(async () => {
    const last = before;
    await quiet(50);
    before = sheet(reader);
    assert(before.top === last.top && before.left === last.left, "The page is still moving");
  });
  return { left: Math.round(before.left), top: Math.round(before.top) };
}

export const pageTests: TestCase[] = [
  {
    name: "a comic turns page by page, by key, wheel and button, and a tap on it shows the controls",
    async run() {
      const reader = await openComic();
      equal(reader.told.fixedLayout.at(-1), true, "told of a fixed layout");
      const start = reader.place();
      for (const [what, on, back] of [
        ["arrow keys", () => keys.press("ArrowRight"), () => keys.press("ArrowLeft")],
        ["vertical arrow keys", () => keys.press("ArrowDown"), () => keys.press("ArrowUp")],
        ["wheel", () => mouse.wheel(MIDDLE, { y: 120 }), () => mouse.wheel(MIDDLE, { y: -120 })],
        ["sideways wheel", () => mouse.wheel(MIDDLE, { x: 120 }), () => mouse.wheel(MIDDLE, { x: -120 })],
      ] as const) {
        await on();
        await until(() => assert(reader.place() > start, `The ${what} did not turn the page`));
        await quiet();
        await back();
        await until(() => equal(reader.place(), start, `place after turning back by the ${what}`));
        await quiet();
      }
      await mouse.click(MIDDLE);
      await until(() => assert(reader.shell.visible, "The controls did not appear"));
      assert(!reader.screen.queryByRole("dialog"), "The page opened as an illustration");
    },
  },
  {
    name: "a novel is told of as no fixed layout, and the zoom keys leave it alone",
    async run() {
      const reader = await openReader({ file: novelFile() });
      equal(reader.told.fixedLayout.includes(true), false, "told of a fixed layout");
      const text = reader.inPage("opening").getBoundingClientRect().width;
      await keys.press("=", "mod");
      await quiet();
      equal(reader.inPage("opening").getBoundingClientRect().width, text, "width of the text");
      equal(remembered(reader), undefined, "remembered zoom");
    },
  },
  {
    name: "the zoom keys step the page's size, show it, and it is remembered for the book",
    async run() {
      const reader = await openComic();
      const fit = sheet(reader);
      await keys.press("=", "mod");
      await sized(reader, fit, 1.1);
      await reader.screen.findByText("110%");
      equal(remembered(reader)?.factor, 1.1, "remembered zoom");
      // Two quick presses are two steps.
      await keys.press("=", "mod");
      await keys.press("=", "mod");
      await sized(reader, fit, 1.5);
      await keys.press("-", "mod");
      await sized(reader, fit, 1.25);
      await keys.press("0", "mod");
      await sized(reader, fit, 1);
      await quiet();
      equal(remembered(reader)?.factor ?? 1, 1, "remembered zoom");
    },
  },
  {
    name: "a pinch on the trackpad zooms the page as it goes and is remembered when it rests",
    async run() {
      const reader = await openComic();
      const fit = sheet(reader);
      const place = reader.place();
      for (let step = 0; step < 4; step++) await mouse.wheel(MIDDLE, { y: -15, ctrl: true });
      await until(() => assert(sheet(reader).width > fit.width * 1.5, "The pinch did not zoom the page"));
      const factor = sheet(reader).width / fit.width;
      await until(() =>
        assert(Math.abs((remembered(reader)?.factor ?? 1) - factor) < 0.02, `Remembered ${remembered(reader)?.factor}`),
      );
      equal(reader.place(), place, "place");
      for (let step = 0; step < 8; step++) await mouse.wheel(MIDDLE, { y: 15, ctrl: true });
      await until(() => assert(sheet(reader).width < fit.width, "The pinch did not shrink the page"));
    },
  },
  {
    name: "a pinch zooms around the point under it",
    async run() {
      const reader = await openComic();
      const fit = sheet(reader);
      const at = { x: 500, y: 500 };
      const under = () => (at.y - sheet(reader).top) / sheet(reader).height;
      const before = under();
      for (let step = 0; step < 5; step++) await mouse.wheel(at, { y: -15, ctrl: true });
      await until(() => assert(sheet(reader).width > fit.width * 1.9, "The pinch did not zoom the page"));
      assert(Math.abs(under() - before) < 0.01, `From ${before.toFixed(3)} down the page to ${under().toFixed(3)}`);
    },
  },
  {
    name: "a pinch beside the page zooms it too",
    async run() {
      const reader = await openComic();
      const fit = sheet(reader);
      assert(fit.left > 40, "The page leaves no margin");
      await mouse.wheel({ x: 10, y: 350 }, { y: -20, ctrl: true });
      await until(() => assert(sheet(reader).width > fit.width * 1.1, "The pinch beside the page did not zoom it"));
    },
  },
  {
    name: "a zoomed page is read through before it turns, by the keys and by the wheel",
    async run() {
      const reader = await openComic();
      const fit = sheet(reader);
      const start = reader.place();
      await zoomedTo(reader, fit, 2);
      const top = await resting(reader);
      await keys.press("ArrowDown");
      await until(() => assert(sheet(reader).top < top.top - 100, "The page did not move up"));
      equal(reader.place(), start, "place after the first press");
      await keys.press("ArrowUp");
      await until(() => assert(sheet(reader).top > top.top, "The page did not move back down"));
      equal(reader.place(), start, "place after moving back over the page");
      for (let presses = 0; reader.place() === start; presses++) {
        assert(presses < 6, "The page never turned");
        await keys.press("ArrowDown");
        await resting(reader);
        await quiet(50);
      }

      const second = reader.place();
      const { top: before } = await resting(reader);
      await mouse.wheel(MIDDLE, { y: 100 });
      await until(() => assert(sheet(reader).top < before, "The wheel did not move the page"));
      await quiet();
      equal(reader.place(), second, "place after a wheel over a zoomed page");
      for (let notches = 0; reader.place() === second; notches++) {
        assert(notches < 20, "The page never turned");
        await mouse.wheel(MIDDLE, { y: 400 });
        await quiet();
      }
    },
  },
  {
    name: "a zoomed page moves to the side before it turns, by the arrow keys and by a click on a tap zone",
    run: () =>
      tapZones({ tapZones: "sides" }, async () => {
        const reader = await openComic();
        const fit = sheet(reader);
        const start = reader.place();
        await zoomedTo(reader, fit, 4);
        const { left } = await resting(reader);
        await keys.press("ArrowRight");
        await until(() => assert(sheet(reader).left < left, "The page did not move to the left"));
        equal(reader.place(), start, "place");
        await keys.press("ArrowLeft");
        await until(() => assert(Math.round(sheet(reader).left) >= left, "The page did not move back"));
        equal(reader.place(), start, "place");
        const before = await resting(reader);
        // Beside the Next page button at the very edge, which turns at once.
        await mouse.click({ x: 760, y: 350 });
        await until(() => assert(sheet(reader).left < before.left, "A click on the right did not move the page"));
        equal(reader.place(), start, "place");
      }),
  },
  {
    name: "a zoomed page's view can be locked and let go, and going back to the fit lets it go",
    async run() {
      const reader = await openComic();
      const fit = sheet(reader);
      await zoomedTo(reader, fit, 2);
      await reader.shell.show(true);
      await mouse.click(await reader.screen.findByRole("button", { name: "Lock the zoomed view" }));
      await reader.screen.findByRole("button", { name: "Unlock the view" });
      equal(remembered(reader)?.locked, true, "lock remembered");
      await keys.press("l", "mod");
      await reader.screen.findByRole("button", { name: "Lock the zoomed view" });
      equal(remembered(reader)?.locked ?? false, false, "lock remembered");
      await keys.press("l", "mod");
      await mouse.click(await reader.screen.findByRole("button", { name: "Reset zoom to fit" }));
      await sized(reader, fit, 1);
      equal(remembered(reader)?.locked ?? false, false, "lock remembered at the fit");
    },
  },
  {
    name: "a locked view is held across the page: a sideways swipe turns it at once",
    async run() {
      const reader = await openComic();
      const fit = sheet(reader);
      const start = reader.place();
      await zoomedTo(reader, fit, 4);
      await keys.press("l", "mod");
      await until(() => equal(remembered(reader)?.locked, true, "lock remembered"));
      await mouse.wheel(MIDDLE, { x: 120 });
      await until(() => assert(reader.place() > start, "The swipe did not turn the page"));
    },
  },
  {
    name: "a book opened again shows the zoom and the part of the page it was left at",
    async run() {
      const reader = await openComic();
      const fit = sheet(reader);
      await zoomedTo(reader, fit, 2);
      await keys.press("ArrowDown");
      const left = await resting(reader);
      await until(() => assert(remembered(reader)?.focus, "The place on the page was not remembered"));
      const { bookId } = reader;
      const progress = reader.told.progress.at(-1);
      await reader.unmount();

      const again = await openComic({ bookId, props: progress ? { initialProgress: progress } : {} });
      await sized(again, fit, 2);
      const back = await resting(again);
      assert(Math.abs(back.top - left.top) < 8, `At ${back.top}, left at ${left.top}`);
    },
  },
  {
    name: "in a scrolled comic the wheel scrolls from page to page",
    async run() {
      const scrollMotion = createScrollMotion();
      const told: boolean[] = [];
      scrollMotion.subscribe(() => told.push(scrollMotion.current()));
      const reader = await openComic({ settings: { fixedLayoutReadingMode: "scroll" }, props: { scrollMotion } });
      await quiet(1000);
      equal(told, [], "motion of a book just opened");
      const start = reader.place();
      assert(reader.view().renderer?.getAttribute("flow") === "scrolled", "The comic opened in pages");
      for (let push = 0; push < 4; push++) await mouse.wheel(MIDDLE, { y: 400 });
      await until(() => assert(reader.place() > start, "The book did not scroll on"));
      await until(() => equal(told, [true, false], "motion by the wheel"));
    },
  },
  {
    name: "pages shown and pages drawn tell the work in the background that the reader is reading",
    async run() {
      const reasons: string[] = [];
      const off = onAppEvent("reader-demand-activity", ({ reason }) => void reasons.push(reason));
      try {
        const file = new File([await makePDFFixture()], "book.pdf", { type: "application/pdf" });
        const reader = await openReader({ file });
        const start = reader.place();
        await until(() => assert(reasons.includes("render"), "No page drawn was told of"));
        reasons.length = 0;
        await keys.press("ArrowRight");
        await until(() => assert(reader.place() > start, "The page did not turn"));
        await until(() => assert(reasons.includes("relocate"), "The page turned to was not told of"));
      } finally {
        off();
      }
    },
  },
  {
    name: "the words of a PDF can be selected and marked",
    async run() {
      const file = new File([await makePDFFixture()], "book.pdf", { type: "application/pdf" });
      const reader = await openReader({ file });
      await keys.press("ArrowRight");
      const words = await until(() => {
        const line = Array.from(reader.page().querySelectorAll("span")).find((span) =>
          span.textContent?.includes("Hello PDF world"),
        );
        assert(line, "The page's text is not there");
        return line;
      });
      const box = words.getBoundingClientRect();
      const page = sheet(reader);
      const y = page.top + box.top + box.height / 2;
      await mouse.drag({ x: page.left + box.left + 1, y }, { x: page.left + box.right - 1, y });
      await reader.screen.findByRole("toolbar", { name: "Actions for the selection" });
      equal(reader.page().getSelection()?.toString().trim(), "Hello PDF world", "selected text");
    },
  },
];
