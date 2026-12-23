/**
 * The page and what comes and goes over it: the reader's top bar, and the
 * status bar that a phone or tablet shows with it. The shell reports the
 * status bar through the `--ra-safe-*` variables, set here as it does.
 */
import { novelFile } from "./books";
import type { TestCase } from "./cases";
import { assert, equal, quiet, until } from "./checks";
import { keys } from "./input";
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
];
