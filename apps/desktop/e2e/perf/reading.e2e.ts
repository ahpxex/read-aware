/**
 * Reading the heaviest books of every kind: opening, turning, jumping and
 * leaving; then the tools of the reader over a long novel, a chapter of a
 * million characters and a long PDF.
 */
import { afterAll, afterEach, beforeAll, describe } from "bun:test";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { openAppearance } from "../appearance";
import { launchReadAware } from "../readaware";
import { BOOKS, closeReaderPanel, openBook, leaveReader, showReaderControls } from "../ui";
import { measureClosing, measureOpening, settled, turnPages, visit } from "./actions";
import { PERF_BOOKS, type PerfBookName, perfBook } from "./books";
import { holds, type Limits, within } from "./limits";

interface Expected {
  open: Limits;
  turn: Limits;
  jump: Limits;
  /** Megabytes, all processes, after some fifty pages. */
  memory: number;
  /** The same some seconds later, once WebKit has let go of what the turning needed. */
  resting?: number;
}

const ordinary: Expected = {
  open: { time: 700, pause: 220 },
  turn: { pause: 100, late: 0.1 },
  jump: { time: 500, pause: 220 },
  memory: 900,
};

const EXPECTED: Record<PerfBookName, Expected> = {
  novel: ordinary,
  pictures: ordinary,
  plainText: ordinary,
  comic: { ...ordinary, memory: 1_100 },
  // Pages are drawn by the page's own thread, one canvas each (issue #72).
  scan: { ...ordinary, turn: { pause: 150, late: 0.2 }, memory: 1_200, resting: 800 },
  textPdf: { ...ordinary, turn: { pause: 150, late: 0.2 }, memory: 1_200, resting: 900 },
  // WebKit lays out a whole chapter at once to find its end.
  endlessChapter: { ...ordinary, open: { time: 1_200, pause: 700 }, jump: { time: 1_800, pause: 1_500 } },
};

async function launchWith(...names: PerfBookName[]): Promise<LaunchedApp> {
  const app = await launchReadAware({ library: [BOOKS.berger.file, ...(await Promise.all(names.map(perfBook)))] });
  await settled(app);
  // The book read last is kept ready behind the shelf; here it is never the one opened next.
  await visit(app, BOOKS.berger.title);
  return app;
}

describe("opening, turning, jumping and leaving", () => {
  let app: LaunchedApp;
  const names = Object.keys(PERF_BOOKS) as PerfBookName[];
  beforeAll(async () => {
    app = await launchWith(...names);
  });
  afterAll(() => app?.close());
  // A failed test leaves its book open.
  afterEach(() => leaveReader(app));

  for (const name of names) {
    test(name, async () => {
      const { open, turn, jump, memory, resting } = EXPECTED[name];
      within(`open ${name}`, await measureOpening(app, name, 3_000), open);
      within(`turn ${name}`, await app.measure(() => turnPages(app, 12), { settle: 300 }), turn);
      await turnPages(app, 40, 150);
      holds(`read ${name}`, await app.memory(), memory);
      if (resting !== undefined) {
        await Bun.sleep(8_000);
        holds(`rest in ${name}`, await app.memory(), resting);
      }

      // The last turn hides the controls once it lands.
      await Bun.sleep(1_000);
      await showReaderControls(app);
      const slider = app.getByRole("slider", { name: "Reading position" });
      const reads = (place: string) => ({
        until: (place: string) =>
          new RegExp(place).test(
            document.querySelector('[role="slider"][aria-valuetext]')?.getAttribute("aria-valuetext") ?? "",
          ),
        arg: place,
        settle: 700,
        timeout: 20_000,
      });
      within(`end of ${name}`, await app.measure(() => slider.press("End"), reads("100%")), jump);
      within(`start of ${name}`, await app.measure(() => slider.press("Home"), reads("^1 /")), jump);

      within(`leave ${name}`, await measureClosing(app), { time: 200, pause: 150 });
      within(`reopen ${name}`, await measureOpening(app, name, 800), { time: 600, pause: open.pause });
      await leaveReader(app);
      await visit(app, BOOKS.berger.title);
    });
  }

  test("nothing went wrong on the way", async () => {
    await expect(app).toHaveLoggedNoErrors();
  });
});

describe("the reader's tools over a long book", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchWith("novel", "endlessChapter", "textPdf");
  });
  afterAll(() => app?.close());
  // A failed test leaves its book open.
  afterEach(() => leaveReader(app));

  /** What a change of the text's size costs: every line of the chapter breaks anew. */
  const books: { name: PerfBookName; search: string; reflow?: Limits; scrolled: Limits }[] = [
    { name: "novel", search: "the", reflow: { pause: 200 }, scrolled: { pause: 250 } },
    { name: "endlessChapter", search: "的", reflow: { pause: 1_700 }, scrolled: { pause: 1_100 } },
    { name: "textPdf", search: "report", scrolled: { pause: 150 } },
  ];

  for (const { name, search, reflow, scrolled } of books) {
    test(name, async () => {
      await openBook(app, PERF_BOOKS[name].title);
      await Bun.sleep(2_000);

      if (name === "novel") {
        await showReaderControls(app);
        const contents = await app.measure(
          () => app.getByRole("button", { name: "Table of contents", exact: true }).click(),
          { until: app.getByRole("region", { name: "Table of contents" }).getByRole("button").nth(3), settle: 500 },
        );
        within("open the contents", contents, { time: 300, pause: 150 });
        await closeReaderPanel(app, "Table of contents");
      }

      await showReaderControls(app);
      await app.getByRole("button", { name: "Search this book" }).click();
      const field = app.getByRole("searchbox", { name: "Search this book" });
      await field.fill(search);
      const found = await app.measure(() => field.press("Enter"), {
        until: app.getByText(/^Text · \d+/).first(),
        settle: 1_500,
        timeout: 40_000,
      });
      within(`search ${name}`, found, { time: 4_000, pause: 200 });
      await app.keyboard.press("Escape");
      await app.keyboard.press("Escape");

      await showReaderControls(app);
      await app.getByRole("button", { name: "Reading appearance" }).click();
      if (reflow) {
        await openAppearance(app, "Advanced typography");
        const size = app.getByRole("slider", { name: "Font Size" });
        const resized = [];
        for (const value of ["24", "18"]) resized.push(await app.measure(() => size.fill(value), { settle: 1_200 }));
        within(`text size of ${name}`, resized, reflow);
      }
      if (reflow) await openAppearance(app, "Page");
      const modes = app.getByRole("group", { name: "Reading Mode" });
      const scroll = modes.getByRole("button", { name: "Scroll" });
      within(`scroll mode of ${name}`, await app.measure(() => scroll.click(), { settle: 1_500 }), scrolled);
      await app.keyboard.press("Escape");
      await Bun.sleep(500);
      within(`scroll ${name}`, await app.measure(() => turnPages(app, 12, 250, "PageDown"), { settle: 300 }), {
        pause: 150,
        late: 0.15,
      });
      await Bun.sleep(1_000);

      const narrower = await app.measure(() => app.setViewport({ width: 900, height: 700 }), { settle: 1_200 });
      within(`resize the window over ${name}`, narrower, { pause: reflow?.pause ?? 200 });
      await app.setViewport({ width: 1280, height: 800 });
      await Bun.sleep(800);
      await leaveReader(app);
    });
  }

  test("nothing went wrong on the way", async () => {
    await expect(app).toHaveLoggedNoErrors();
  });
});
