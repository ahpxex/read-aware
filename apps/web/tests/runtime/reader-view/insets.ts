/**
 * The page and what comes and goes over it: the reader's top bar, and the
 * status bar that a phone or tablet shows with it. The shell reports the
 * status bar through the `--ra-safe-*` variables, set here as it does.
 */
import { createScrollMotion } from "@/features/reader/lib/scroll-motion";
import { novelFile } from "./books";
import type { TestCase } from "./cases";
import { assert, equal, quiet, until } from "./checks";
import { keys, mouse } from "./input";
import { openComic } from "./pages";
import { openReader, type Reader } from "./reader";

const STATUS_BAR = 24;
/** The reader's top bar: 3rem under the status bar. */
const TOP_BAR = 48 + STATUS_BAR;

const root = document.documentElement;
const showStatusBar = (shown: boolean) => root.style.setProperty("--ra-safe-top", `${shown ? STATUS_BAR : 0}px`);

/** A shell whose status bar takes `STATUS_BAR`, shown until the reader hides it. */
async function withStatusBar(test: () => Promise<void>) {
  root.style.setProperty("--ra-safe-top-full", `${STATUS_BAR}px`);
  showStatusBar(true);
  try {
    await test();
  } finally {
    root.style.removeProperty("--ra-safe-top-full");
    root.style.removeProperty("--ra-safe-top");
  }
}

/** The top of every line of text on the page being shown, in this window. */
function lineTops(reader: Reader): number[] {
  const frame = reader.page().defaultView?.frameElement;
  assert(frame, "The page has no frame");
  const at = frame.getBoundingClientRect();
  return Array.from(reader.page().querySelectorAll("p"))
    .flatMap((paragraph) => {
      const range = reader.page().createRange();
      range.selectNodeContents(paragraph);
      return Array.from(range.getClientRects());
    })
    .filter((line) => line.width > 0 && at.left + line.left >= 0 && at.left + line.right <= window.innerWidth)
    .map((line) => at.top + line.top);
}

const topOfPage = (reader: Reader) => reader.page().defaultView!.frameElement!.getBoundingClientRect().top;
const heightOfPage = (reader: Reader) => reader.page().defaultView!.innerHeight;

export const insetTests: TestCase[] = [
  {
    name: "a turn that hides the controls, and the status bar with them, stays turned",
    run: () =>
      withStatusBar(async () => {
        for (const readingMode of ["paginated-double", "paginated-single"] as const) {
          let reader: Reader | undefined;
          reader = await openReader({
            file: novelFile(),
            settings: { readingMode },
            props: {
              floatingTopBar: true,
              stripSpace: { top: true, bottom: true },
              onContentScroll: () => {
                void reader?.shell.show(false);
                showStatusBar(false);
              },
            },
          });
          const height = heightOfPage(reader);
          for (let turn = 1; turn <= 3; turn++) {
            await reader.shell.show(true);
            showStatusBar(true);
            await quiet(100);
            const before = reader.place();
            await keys.press("ArrowRight");
            await until(() => assert(reader!.place() > before, `Turn ${turn} did not turn the page (${readingMode})`));
            const turned = reader.place();
            await until(() => assert(!reader!.shell.visible, "The turn left the controls up"));
            await quiet();
            equal(reader.place(), turned, `place after turn ${turn} (${readingMode})`);
            equal(heightOfPage(reader), height, `height of the page (${readingMode})`);
          }
          await reader.unmount();
        }
      }),
  },
  {
    name: "the floating top bar covers no line of a page, which takes the room back once the bar is pinned",
    run: () =>
      withStatusBar(async () => {
        for (const readingMode of ["paginated-double", "paginated-single"] as const) {
          const reader = await openReader({
            file: novelFile(),
            settings: { readingMode },
            props: { floatingTopBar: true },
          });
          const { place } = reader;
          // The first page starts lower, so the pages after it are the ones to look at.
          const start = place();
          await keys.press("ArrowRight");
          await until(() => assert(place() > start, "The page did not turn"));
          await quiet();
          const floating = Math.min(...lineTops(reader));
          assert(floating >= TOP_BAR, `A line starts at ${floating}, under the bar's ${TOP_BAR} (${readingMode})`);
          assert(floating < TOP_BAR + 24, `The text starts at ${floating}, far below the bar (${readingMode})`);
          const top = topOfPage(reader);
          await reader.set({ floatingTopBar: false });
          await until(() =>
            assert(
              topOfPage(reader) < top,
              `With the bar out of the way the text still starts at ${top} (${readingMode})`,
            ),
          );
          await reader.unmount();
        }
      }),
  },
  {
    name: "scrolled pages run to the window's edges, which the page covers again where they come to rest",
    run: () =>
      withStatusBar(async () => {
        const STRIP = 24;
        const middle = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
        for (const [what, open] of [
          [
            "a novel",
            async (props: object) => openReader({ file: novelFile(), settings: { readingMode: "scroll" }, props }),
          ],
          ["a comic", (props: object) => openComic({ settings: { fixedLayoutReadingMode: "scroll" }, props })],
        ] as const) {
          const scrollMotion = createScrollMotion();
          const reader = await open({ scrollMotion, stripSpace: { top: true, bottom: true } });
          await quiet(500);
          const edges = document.querySelector<HTMLElement>("[data-ra-page-edges]");
          assert(edges, `${what} has no covered edges`);
          const opacity = () => Number(getComputedStyle(edges).opacity);
          /** Whether what is under this point of the window belongs to the cover rather than to the page. */
          const covered = (y: number) => edges.contains(document.elementFromPoint(middle.x, y));
          const [first, last] = [2, window.innerHeight - 2];
          const atRest = () => {
            equal(opacity(), 1, `cover of ${what} at rest`);
            equal(
              [first, STATUS_BAR + STRIP - 2, STATUS_BAR + STRIP + 2, window.innerHeight - STRIP - 2, last].map(
                covered,
              ),
              [true, true, false, false, true],
              `covered heights of ${what}`,
            );
          };
          atRest();
          // The page starts below the edge, and none of its room is lost to it.
          const start = topOfPage(reader);
          assert(start >= STATUS_BAR + STRIP, `${what} starts at ${start}, under its header`);

          let moved = false;
          const off = scrollMotion.subscribe(() => (moved ||= scrollMotion.current()));
          await mouse.wheel(middle, { y: 300 });
          await until(() => assert(moved, `${what} did not scroll`));
          await until(() => {
            if (scrollMotion.current())
              equal([first, last].map(covered), [false, false], `covered edges of moving ${what}`);
            assert(!scrollMotion.current() || opacity() < 1, `The edges of ${what} stay covered while it scrolls`);
            assert(topOfPage(reader) < STATUS_BAR, `${what} did not move up through its edge`);
          });
          await until(() => {
            assert(!scrollMotion.current(), `${what} is still scrolling`);
            atRest();
          });
          off();

          // The covered edge is the page's margin: a tap there calls up the controls.
          equal(reader.shell.visible, false, "controls before the tap");
          await mouse.click({ x: middle.x, y: last });
          await until(() => assert(reader.shell.visible, `A tap on the edge of ${what} did nothing`));
          await reader.unmount();
        }
      }),
  },
  {
    name: "without a header and footer a scrolled page is never covered, and still starts clear of the status bar",
    run: () =>
      withStatusBar(async () => {
        const middle = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
        for (const [what, open] of [
          [
            "a novel",
            async (props: object) => openReader({ file: novelFile(), settings: { readingMode: "scroll" }, props }),
          ],
          ["a comic", (props: object) => openComic({ settings: { fixedLayoutReadingMode: "scroll" }, props })],
        ] as const) {
          const scrollMotion = createScrollMotion();
          const reader = await open({ scrollMotion, stripSpace: { top: false, bottom: false } });
          await quiet(500);
          const start = topOfPage(reader);
          assert(start >= STATUS_BAR, `${what} starts at ${start}, under the status bar`);
          let moved = false;
          const off = scrollMotion.subscribe(() => (moved ||= scrollMotion.current()));
          await mouse.wheel(middle, { y: 300 });
          await until(() => assert(moved && !scrollMotion.current(), `${what} did not scroll and come to rest`));
          off();
          assert(topOfPage(reader) < 0, `${what} did not move up through the edge`);
          equal(document.querySelectorAll("[data-ra-page-edges]").length, 0, `covers over ${what} at rest`);
          // A strip on one side covers that side alone.
          await reader.set({ stripSpace: { top: false, bottom: true } });
          await until(() => {
            const edges = document.querySelector("[data-ra-page-edges]");
            assert(edges, `The footer of ${what} covers nothing`);
            equal(
              [2, window.innerHeight - 2].map((y) => edges.contains(document.elementFromPoint(middle.x, y))),
              [false, true],
              `covered ends of ${what} with a footer alone`,
            );
          });
          await reader.unmount();
        }
      }),
  },
];
