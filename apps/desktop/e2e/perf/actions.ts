/** What the performance suites do over and over: scroll at a steady pace, turn pages, type as a person does. */
import { type App, expect, type Locator, type Measurement } from "@ahpx/understudy";
import { bookPage, coverOf, leaveReader, showReaderControls } from "../ui";
import { PERF_BOOKS, type PerfBookName } from "./books";

/** The app's pages are there exactly while no book is open. */
export function shelfNavigation(app: App): Locator {
  return app.getByRole("navigation", { name: "Primary navigation" });
}

/** Long enough for a pause to be the action's own, not the app still starting. */
export async function settled(app: App): Promise<void> {
  await expect(async () => {
    const { load } = await app.cpu(1_000);
    if (load > 0.1) throw new Error(`The app still uses ${Math.round(load * 100)}% of a core`);
  }).toPass({ timeout: 60_000 });
}

/** Opens a perf book from the shelf, measured until the reader is in the shelf's place. */
export async function measureOpening(app: App, name: PerfBookName, settle = 2_000): Promise<Measurement> {
  const cover = coverOf(app, PERF_BOOKS[name].title);
  const measured = await app.measure(() => cover.click(), {
    until: { locator: shelfNavigation(app), state: "detached" },
    settle,
    timeout: 60_000,
  });
  await expect(bookPage(app).locator("body > *").first()).toBeAttached();
  return measured;
}

/** Leaves the open book, measured until the shelf is back. */
export async function measureClosing(app: App): Promise<Measurement> {
  await showReaderControls(app);
  return await app.measure(() => app.getByRole("button", { name: "Back to shelf" }).click(), {
    until: shelfNavigation(app),
    settle: 1_000,
  });
}

/** Turns `count` pages, one every `pace` milliseconds. */
export async function turnPages(app: App, count: number, pace = 300, key = "ArrowRight"): Promise<void> {
  for (let turned = 0; turned < count; turned++) {
    await app.keyboard.press(key);
    await Bun.sleep(pace);
  }
}

/** Types one character after another with a person's pauses, so that each has its own frame to answer in. */
export async function typeSlowly(app: App, text: string): Promise<void> {
  for (const character of text) {
    await app.keyboard.type(character);
    await Bun.sleep(90);
  }
}

/** Scrolls the page's tallest scroll area by `step` pixels in each of `frames` frames, and measures it. */
export function measureScrolling(app: App, step: number, frames = 120): Promise<Measurement> {
  return app.measure(() =>
    app.evaluate(
      async ({ step, frames }) => {
        const surface = [...document.querySelectorAll(".ra-scrollarea")].sort(
          (a, b) => b.scrollHeight - a.scrollHeight,
        )[0]!;
        const from = surface.scrollTop;
        for (let frame = 0; frame < frames; frame++) {
          surface.scrollTop += step;
          await new Promise((next) => requestAnimationFrame(next));
        }
        if (surface.scrollTop - from < step * frames * 0.9) throw new Error("The page has too little to scroll");
      },
      { step, frames },
      { timeout: 30_000 },
    ),
  );
}

/** Reads a book for a moment and goes back to the shelf. */
export async function visit(app: App, title: string | RegExp, turns = 0): Promise<void> {
  await coverOf(app, title).click();
  await expect(shelfNavigation(app)).toHaveCount(0);
  await Bun.sleep(500);
  await turnPages(app, turns, 150);
  await leaveReader(app);
}
