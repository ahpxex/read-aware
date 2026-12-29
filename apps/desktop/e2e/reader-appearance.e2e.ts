import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { type App, expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import {
  appearanceChoice as choice,
  chooseAppearance as choose,
  closeAppearance,
  openAppearance,
  setBookOnly,
} from "./appearance";
import { BOOKS, bookPage, goToChapter3, leaveReader, openBook } from "./ui";

/**
 * What each reading appearance control does to the page itself, not to its own
 * pressed state: the figures below are read off the rendered paragraph.
 */

/** A body paragraph of chapter 3 that opens with the publisher's first-line indent. */
const PARAGRAPH = /^Now comes the dilemma\./;

/** The paragraph's rendered typography, in the units the controls speak. */
function paragraphStyle(app: App) {
  return bookPage(app)
    .getByText(PARAGRAPH)
    .evaluate((element) => {
      const style = getComputedStyle(element);
      const size = Number.parseFloat(style.fontSize);
      const round = (value: number) => Math.round(value * 100) / 100;
      return {
        fontSize: round(size),
        fontWeight: style.fontWeight,
        lineHeight: round(Number.parseFloat(style.lineHeight) / size),
        // Engines snap lengths to a fraction of a pixel; a tenth is what matters.
        spacing: Math.round(Number.parseFloat(style.marginBottom) * 10) / 10,
        indent: round(Number.parseFloat(style.textIndent) / size),
        align: style.textAlign,
        // A paragraph that runs on to the next page has a box on each; a line is as wide as one.
        width: Math.round(element.getClientRects()[0]?.width ?? 0),
      };
    });
}

type ParagraphStyle = Awaited<ReturnType<typeof paragraphStyle>>;

/** Waits for the page to show the given figures; a change re-lays the section out. */
function expectParagraph(app: App, figures: Partial<ParagraphStyle>): Promise<void> {
  return expect(async () => assert(await paragraphStyle(app)).toMatchObject(figures)).toPass();
}

/** The page's own background and text colours, as [red, green, blue]. */
function pageColors(app: App) {
  return bookPage(app)
    .locator("body")
    .evaluate((body) => {
      const style = getComputedStyle(body);
      const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
      return { background: channels(style.backgroundColor), text: channels(style.color) };
    });
}

const brightness = (channels: number[]) => channels.reduce((sum, channel) => sum + channel, 0) / channels.length;

describe("reading appearance", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file] });
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    await openAppearance(app, "Page");
    // One column, so the text width alone decides how wide a line is.
    await choose(app, "Reading Mode", "Single Page");
  });
  afterAll(() => app?.close());

  test("a page nobody chose a color for is a soft white in the light app", async () => {
    await expect(choice(app, "Page Color", "Auto")).toHaveAttribute("aria-pressed", "true");
    await expect(async () => {
      assert((await pageColors(app)).background).toEqual([250, 250, 249]);
    }).toPass();
  });

  test("each typography choice changes the paragraph it names", async () => {
    await openAppearance(app, "Text");
    await choose(app, "Font Size", "Medium");
    const medium = (await paragraphStyle(app)).fontSize;
    await choose(app, "Font Size", "Large");
    await expect(async () => assert((await paragraphStyle(app)).fontSize).toBeGreaterThan(medium)).toPass();

    await choose(app, "Font Weight", "Bold");
    await expectParagraph(app, { fontWeight: "700" });
    await choose(app, "Font Weight", "Regular");
    await expectParagraph(app, { fontWeight: "400" });

    await openAppearance(app, "Layout");
    await choose(app, "Line Spacing", "Compact");
    // The book is in English: text in an alphabet is set closer than Chinese.
    await expectParagraph(app, { lineHeight: 1.4 });
    await choose(app, "Line Spacing", "Relaxed");
    await expectParagraph(app, { lineHeight: 1.85 });

    await choose(app, "Paragraph Spacing", "Tight");
    // Spacing follows the text size: 0.6 and 1.8 of the 19px chosen above.
    await expectParagraph(app, { spacing: 11.4 });
    await choose(app, "Paragraph Spacing", "Loose");
    await expectParagraph(app, { spacing: 34.2 });

    await choose(app, "First-line indent", "None");
    await expectParagraph(app, { indent: 0 });
    await choose(app, "First-line indent", "2 chars");
    await expectParagraph(app, { indent: 2 });

    await choose(app, "Text Alignment", "Justified");
    await expectParagraph(app, { align: "justify" });
    await choose(app, "Text Alignment", "Left");
    await expectParagraph(app, { align: "start" });
  });

  test("a wider text makes the lines longer, up to the whole window, and the narrow one brings them back", async () => {
    await openAppearance(app, "Page");
    await expect(choice(app, "Text width", "Narrow")).toHaveAttribute("aria-pressed", "true");
    const { width: narrow, fontSize } = await paragraphStyle(app);
    // The reading measure: 38 of the text's own size, however wide the window.
    assert(Math.round(narrow / fontSize)).toBe(38);
    // Lines that fill the window have nowhere left to grow: on a small screen that is before "Full".
    const full = (await app.viewport()).width * 0.85;
    let before = narrow;
    for (const wider of ["Medium", "Wide", "Full"]) {
      await choose(app, "Text width", wider);
      await expect(async () =>
        assert((await paragraphStyle(app)).width).toBeGreaterThan(Math.min(before + 40, full)),
      ).toPass();
      before = (await paragraphStyle(app)).width;
    }
    assert(before).toBeGreaterThan(full);
    await choose(app, "Text width", "Narrow");
    await expectParagraph(app, { width: narrow });
  });

  test("the page color repaints the page and keeps its text readable", async () => {
    await choose(app, "Page Color", "Dark");
    await expect(async () => {
      const { background, text } = await pageColors(app);
      assert(brightness(background)).toBeLessThan(70);
      assert(brightness(text)).toBeGreaterThan(160);
    }).toPass();
    await choose(app, "Page Color", "Cream");
    await expect(async () => {
      const { background, text } = await pageColors(app);
      assert(brightness(background)).toBeGreaterThan(200);
      assert(brightness(text)).toBeLessThan(100);
      // Cream is a tint of the white: more red than blue.
      assert(background[0]).toBeGreaterThan((background[2] ?? 255) + 5);
    }).toPass();
    const cream = (await pageColors(app)).background;
    await choose(app, "Page Color", "Sepia");
    await expect(async () => {
      const { background, text } = await pageColors(app);
      assert(brightness(background)).toBeLessThan(brightness(cream) - 5);
      assert(brightness(background)).toBeGreaterThan(200);
      assert(brightness(text)).toBeLessThan(100);
    }).toPass();
  });

  test("advanced typography sets the exact values it shows", async () => {
    const before = await paragraphStyle(app);
    await openAppearance(app, "Advanced typography");
    const size = app.getByRole("slider", { name: "Font Size" });
    // They start from the choices made by name.
    await expect(size).toHaveAttribute("aria-valuetext", `${before.fontSize} px`);
    await size.fill("23");
    await expect(size).toHaveAttribute("aria-valuetext", "23 px");
    await expectParagraph(app, { fontSize: 23, lineHeight: before.lineHeight });
    // The exact width steps by a percent of the window on each side.
    const { width } = await app.viewport();
    assert(Math.abs((await paragraphStyle(app)).width - before.width)).toBeLessThanOrEqual(width / 50);
    await app.getByRole("slider", { name: "Line Spacing" }).fill("1.7");
    await expectParagraph(app, { fontSize: 23, lineHeight: 1.7 });

    // The other measures, each taken back to its named choice at once.
    await app.getByRole("slider", { name: "Paragraph Spacing" }).fill("1.5");
    await expectParagraph(app, { spacing: 34.5 });
    await app.getByRole("slider", { name: "Indent" }).fill("3");
    await expectParagraph(app, { indent: 3 });
    const text = app.getByRole("slider", { name: "Text width" });
    await text.fill("90");
    await expect(text).toHaveAttribute("aria-valuetext", "90%");
    await expect(async () => assert((await paragraphStyle(app)).width).toBeGreaterThan(width * 0.8)).toPass();
    await app.getByRole("button", { name: "Restore presets" }).click();
    await expectParagraph(app, before);
    await expect(app.getByRole("button", { name: "Restore presets" })).toHaveCount(0);
    await size.fill("23");
    await app.getByRole("slider", { name: "Line Spacing" }).fill("1.7");
    await expectParagraph(app, { fontSize: 23, lineHeight: 1.7 });
  });

  test("the font chosen from the list is the page's", async () => {
    const family = () =>
      bookPage(app)
        .getByText(PARAGRAPH)
        .evaluate((element) => getComputedStyle(element).fontFamily);
    await openAppearance(app, "Text");
    await app.getByRole("button", { name: /Change font$/ }).click();
    await app.getByRole("button", { name: "Literata", exact: true }).click();
    await expect(async () => assert(await family()).toMatch(/^"?Literata/)).toPass();
    // The way back, after the toolbar's button of the same name.
    await app.getByRole("button", { name: "Reading appearance" }).last().click();
    await expect(app.getByRole("button", { name: "Literata Change font" })).toBeVisible();
  });

  test("everything chosen survives a restart, on the page and in the controls", async () => {
    const chosen = await paragraphStyle(app);
    const colors = await pageColors(app);
    await closeAppearance(app);
    app = await app.restart();
    await openBook(app, BOOKS.refactoring.title);
    await expectParagraph(app, chosen);
    assert(await pageColors(app)).toEqual(colors);
    await openAppearance(app, "Advanced typography");
    await expect(app.getByRole("slider", { name: "Font Size" })).toHaveAttribute("aria-valuetext", "23 px");
    await openAppearance(app, "Page");
    await expect(choice(app, "Page Color", "Sepia")).toHaveAttribute("aria-pressed", "true");
    await expect(choice(app, "Reading Mode", "Single Page")).toHaveAttribute("aria-pressed", "true");
  });

  test("a look given to one book leaves the others alone, and following all books again drops it", async () => {
    await openAppearance(app, "Advanced typography");
    await setBookOnly(app, true);
    await app.getByRole("slider", { name: "Font Size" }).fill("31");
    await expectParagraph(app, { fontSize: 31 });
    await closeAppearance(app);

    await leaveReader(app);
    await openBook(app, BOOKS.berger.title);
    await openAppearance(app, "Advanced typography");
    await expect(app.getByRole("switch", { name: "Only this book" })).not.toBeChecked();
    await expect(app.getByRole("slider", { name: "Font Size" })).toHaveAttribute("aria-valuetext", "23 px");
    const bodySize = () =>
      bookPage(app)
        .locator("body")
        .evaluate((body) => getComputedStyle(body).fontSize);
    await expect(async () => assert(await bodySize()).toBe("23px")).toPass();
    await closeAppearance(app);

    await leaveReader(app);
    await openBook(app, BOOKS.refactoring.title);
    await expectParagraph(app, { fontSize: 31 });
    await openAppearance(app, "Advanced typography");
    await setBookOnly(app, false);
    await expectParagraph(app, { fontSize: 23 });
  });
});
