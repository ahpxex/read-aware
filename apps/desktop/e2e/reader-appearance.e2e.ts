import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { type App, expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import { BOOKS, bookPage, goToChapter3, leaveReader, openBook, showReaderControls } from "./ui";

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

/** Presses one end of a stepper (text size, font weight) until it stands at the step asked for. */
async function stepTo(app: App, group: string, button: string, value: string): Promise<void> {
  const stepper = app.getByRole("group", { name: group, exact: true });
  const reached = stepper.getByText(value, { exact: true });
  for (let presses = 0; presses < 8 && (await reached.count()) === 0; presses += 1) {
    await stepper.getByRole("button", { name: button, exact: true }).click();
  }
  await expect(reached).toBeVisible();
}

/** Opens the reading appearance popover, unless it is open already. */
async function openAppearance(app: App): Promise<void> {
  const mode = app.getByRole("group", { name: "Reading Mode" });
  if ((await mode.count()) > 0) return;
  await showReaderControls(app);
  await app.getByRole("button", { name: "Reading appearance" }).click();
  await expect(mode).toBeVisible();
}

async function closeAppearance(app: App): Promise<void> {
  await app.keyboard.press("Escape");
  await expect(app.getByRole("group", { name: "Reading Mode" })).toHaveCount(0);
}

const choice = (app: App, group: string, option: string) =>
  app.getByRole("group", { name: group, exact: true }).getByRole("button", { name: option, exact: true });

async function choose(app: App, group: string, option: string): Promise<void> {
  await choice(app, group, option).click();
  await expect(choice(app, group, option)).toHaveAttribute("aria-pressed", "true");
}

async function choosePageColor(app: App, name: string): Promise<void> {
  const picker = app.getByRole("combobox", { name: "Page Color" });
  await picker.click();
  await app.getByRole("option", { name, exact: true }).click();
  await expect(picker).toContainText(name);
}

describe("reading appearance", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file] });
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    await openAppearance(app);
    // One column, so the page margins alone decide how wide a line is.
    await choose(app, "Reading Mode", "Single Page");
  });
  afterAll(() => app?.close());

  test("each typography choice changes the paragraph it names", async () => {
    await stepTo(app, "Font Size", "Larger text", "Medium");
    const medium = (await paragraphStyle(app)).fontSize;
    await stepTo(app, "Font Size", "Larger text", "Large");
    await expect(async () => assert((await paragraphStyle(app)).fontSize).toBeGreaterThan(medium)).toPass();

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

    await stepTo(app, "Font Weight", "Bolder text", "Bold");
    await expectParagraph(app, { fontWeight: "700" });
    await stepTo(app, "Font Weight", "Lighter text", "Regular");
    await expectParagraph(app, { fontWeight: "400" });
  });

  test("narrower page margins make the lines longer, and wide ones bring them back", async () => {
    await expect(choice(app, "Page margins", "Wide")).toHaveAttribute("aria-pressed", "true");
    const { width: wide, fontSize } = await paragraphStyle(app);
    // The reading measure: 38 of the text's own size, however wide the window.
    assert(Math.round(wide / fontSize)).toBe(38);
    await choose(app, "Page margins", "Narrow");
    await expect(async () => assert((await paragraphStyle(app)).width).toBeGreaterThan(wide + 40)).toPass();
    await choose(app, "Page margins", "Wide");
    await expectParagraph(app, { width: wide });
  });

  test("the page color repaints the page and keeps its text readable", async () => {
    await choosePageColor(app, "Dark");
    await expect(async () => {
      const { background, text } = await pageColors(app);
      assert(brightness(background)).toBeLessThan(70);
      assert(brightness(text)).toBeGreaterThan(160);
    }).toPass();
    await choosePageColor(app, "Warm");
    await expect(async () => {
      const { background, text } = await pageColors(app);
      assert(brightness(background)).toBeGreaterThan(200);
      assert(brightness(text)).toBeLessThan(100);
      // Warm is paper: more red than blue.
      assert(background[0]).toBeGreaterThan((background[2] ?? 255) + 5);
    }).toPass();
  });

  test("advanced typography sets the exact values it shows", async () => {
    const before = await paragraphStyle(app);
    await app.getByRole("switch", { name: "Advanced typography" }).click();
    const size = app.getByRole("slider", { name: "Font Size" });
    // Switching modes seeds the exact values from the presets: the text stays put.
    await expect(size).toHaveAttribute("aria-valuetext", `${before.fontSize} px`);
    await expectParagraph(app, { fontSize: before.fontSize, lineHeight: before.lineHeight });
    // The exact margin steps by a percent of the window on each side.
    const { width } = await app.viewport();
    assert(Math.abs((await paragraphStyle(app)).width - before.width)).toBeLessThanOrEqual(width / 50);

    await size.fill("23");
    await expect(size).toHaveAttribute("aria-valuetext", "23 px");
    await expectParagraph(app, { fontSize: 23 });
    await app.getByRole("slider", { name: "Line Spacing" }).fill("1.7");
    await expectParagraph(app, { fontSize: 23, lineHeight: 1.7 });
  });

  test("everything chosen survives a restart, on the page and in the controls", async () => {
    const chosen = await paragraphStyle(app);
    const colors = await pageColors(app);
    await closeAppearance(app);
    app = await app.restart();
    await openBook(app, BOOKS.refactoring.title);
    await expectParagraph(app, chosen);
    assert(await pageColors(app)).toEqual(colors);
    await openAppearance(app);
    await expect(app.getByRole("switch", { name: "Advanced typography" })).toBeChecked();
    await expect(app.getByRole("slider", { name: "Font Size" })).toHaveAttribute("aria-valuetext", "23 px");
    await expect(app.getByRole("combobox", { name: "Page Color" })).toContainText("Warm");
    await expect(choice(app, "Reading Mode", "Single Page")).toHaveAttribute("aria-pressed", "true");
  });

  test("a look given to one book leaves the others alone, and following all books again drops it", async () => {
    await choose(app, "Apply to", "This book");
    await app.getByRole("slider", { name: "Font Size" }).fill("31");
    await expectParagraph(app, { fontSize: 31 });
    await closeAppearance(app);

    await leaveReader(app);
    await openBook(app, BOOKS.berger.title);
    await openAppearance(app);
    await expect(choice(app, "Apply to", "All books")).toHaveAttribute("aria-pressed", "true");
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
    await openAppearance(app);
    await choose(app, "Apply to", "All books");
    await expectParagraph(app, { fontSize: 23 });
  });
});
