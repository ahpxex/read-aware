/**
 * How a scrolled book ends at the header and footer: its text fades into the
 * page's paper there rather than being cut through, and no line stays faded
 * for a reader who goes on by the screen.
 */
import { expect as assert } from "bun:test";
import { type App, expect } from "@ahpx/understudy";
import { readPng } from "./images";
import { bookPage } from "./ui";

/** Where the paper over the page's edges ends, from the window's top, in CSS pixels. */
function readingArea(app: App): Promise<{ top: number; bottom: number; width: number }> {
  return app.evaluate(() => {
    const edges = document.querySelector("[data-ra-page-edges]");
    // Not only the topmost element: on Linux the window's own resize handles lie over its outermost pixels.
    const covered = (y: number) =>
      document.elementsFromPoint(window.innerWidth / 2, y).some((element) => edges?.contains(element));
    let top = 0;
    while (top < window.innerHeight && covered(top)) top++;
    let bottom = window.innerHeight;
    while (bottom > top && covered(bottom - 1)) bottom--;
    return { top, bottom, width: window.innerWidth };
  });
}

/** Colors the open section all black, its text with it, or gives it its own colors back. */
function blacken(app: App, black: boolean): Promise<void> {
  return bookPage(app)
    .locator("body")
    .first()
    .evaluate((body, on) => {
      const page = body.ownerDocument;
      page.getElementById("e2e-black")?.remove();
      if (!on) return;
      const style = page.createElement("style");
      style.id = "e2e-black";
      style.textContent = "html, html * { background: #000 !important; color: #000 !important; }";
      page.head.append(style);
    }, black);
}

/** The part of the section whose lines show in full strength, and every line of it, in the section's own coordinates. */
async function clearLines(app: App): Promise<{ from: number; to: number; lines: { top: number; bottom: number }[] }> {
  const area = await readingArea(app);
  return bookPage(app)
    .locator("body")
    .first()
    .evaluate(
      (body, { top, bottom, fade }) => {
        const page = body.ownerDocument;
        const frame = page.defaultView!.frameElement!.getBoundingClientRect();
        const text = page.createRange();
        text.selectNodeContents(body);
        return {
          from: top + fade - frame.top,
          to: bottom - fade - frame.top,
          lines: Array.from(text.getClientRects(), (line) => ({ top: line.top, bottom: line.bottom })).filter(
            // A line of text, not the box of a paragraph.
            (line) => line.bottom > line.top && line.bottom - line.top < 60,
          ),
        };
      },
      { top: area.top, bottom: area.bottom, fade: FADE },
    );
}

/** How far the paper fades over the text (`PAGE_EDGE_FADE_PX`). */
const FADE = 24;
/** Longer than a scroll takes to come to rest and its edges to be covered again. */
const AT_REST_MS = 1200;

/** With a book open in scroll mode, without its header and footer: checks that its text has the whole window at rest too. */
export async function expectTextToTheEdges(app: App): Promise<void> {
  await app.keyboard.press("PageDown");
  await Bun.sleep(AT_REST_MS);
  await expect(app.getByLabel("Header", { exact: true })).toHaveCount(0);
  await expect(app.getByLabel("Footer", { exact: true })).toHaveCount(0);
  const { top, bottom } = await readingArea(app);
  assert({ top, bottom }).toEqual({ top: 0, bottom: await app.evaluate(() => window.innerHeight) });
  const engine = await app.locator("foliate-paginator").evaluate((book) => {
    const box = book.getBoundingClientRect();
    // Within the rounding of CSS pixels.
    return [box.top, window.innerHeight - box.bottom].map((side) => Math.abs(Math.round(side)));
  });
  assert(engine).toEqual([0, 0]);
  // Back where it was: what scrolls on from the end of a chapter jumps to the next.
  await app.keyboard.press("PageUp");
  await Bun.sleep(AT_REST_MS);
}

/** With a book open in scroll mode: checks its edges somewhere in the middle of its text. */
export async function expectSoftPageEdges(app: App): Promise<void> {
  // Somewhere with text cut off above as well as below.
  await expect(async () => {
    await app.keyboard.press("PageDown");
    await Bun.sleep(AT_REST_MS);
    const { from, to, lines } = await clearLines(app);
    assert(lines.some((line) => line.bottom < from - FADE)).toBe(true);
    assert(lines.some((line) => line.top > to + FADE)).toBe(true);
  }).toPass();

  await blacken(app, true);
  try {
    const area = await readingArea(app);
    // A screenshot can be ahead of the page's own painting.
    const painted = async () => {
      const shot = readPng(await app.screenshot());
      const middle = shot.at(Math.round(shot.width / 2), Math.round(shot.height / 2));
      assert(Math.max(...middle.slice(0, 3))).toBeLessThan(10);
      return shot;
    };
    let screen!: Awaited<ReturnType<typeof painted>>;
    await expect(async () => {
      screen = await painted();
    }).toPass();
    const scale = screen.width / area.width;
    /** How light the middle of the screen is at a height, 0 black to 1 the page's paper. */
    const light = (y: number) => {
      const [r, g, b] = screen.at(Math.round(screen.width / 2), Math.round(y * scale));
      return (r + g + b) / 3 / paper;
    };
    let paper = 1;
    paper = light(area.top - 2);
    for (const [edge, into] of [
      [area.top, 1],
      [area.bottom, -1],
    ] as const) {
      assert(light(edge - into * 2)).toBeCloseTo(1, 1);
      const across = Array.from({ length: FADE / 2 }, (_, step) => light(edge + into * (step * 2 + 1)));
      // From paper to page a little with every pixel: a hard edge would jump.
      for (const [step, value] of across.entries()) {
        const before = step ? across[step - 1] : 1;
        assert(value).toBeLessThanOrEqual(before + 0.01);
        assert(before - value).toBeLessThan(0.25);
      }
      assert(across[across.length / 2]).toBeGreaterThan(0.25);
      assert(across[across.length / 2]).toBeLessThan(0.75);
      assert(light(edge + into * (FADE + 3))).toBeLessThan(0.05);
    }
  } finally {
    await blacken(app, false);
  }

  // What is faded at the foot of one screen is clear on the next.
  const before = await clearLines(app);
  await app.keyboard.press("PageDown");
  await Bun.sleep(AT_REST_MS);
  const after = await clearLines(app);
  assert(after.from).toBeGreaterThan(before.from);
  const faded = after.lines.filter(
    ({ top, bottom }) => top >= before.from && bottom <= after.to && !(bottom <= before.to) && !(top >= after.from),
  );
  assert(faded).toEqual([]);
}
