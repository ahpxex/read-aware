/**
 * Reading Time says how long each chapter takes beside the reader's contents,
 * and, once the reader places it, how much of the chapter is left at the foot
 * of the page. On the shelf it says how much of a book being read is left,
 * once the reader asks for it.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  backToShelf,
  closeReaderPanel,
  closeSettings,
  coverOf,
  goToChapter3,
  openBook,
  openPluginPage,
  openReaderPanel,
  openSettingsPage,
  installRepoPlugin,
} from "./ui";

const NAME = "Reading Time";
const CHAPTER_3 = /^Chapter 3/;

describe("the Reading Time plugin", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
    await installRepoPlugin(app, "reading-time", NAME);
  });
  afterAll(() => app?.close());

  const footer = () => app.getByLabel("Footer", { exact: true });
  /** The minutes a strip or a row of the contents speaks of. */
  const minutesIn = (text: string) => {
    const [, hours, minutes] = /(?:(\d+) hr)?\s*(?:(\d+) min)?/.exec(text.slice(text.search(/\d+ (?:hr|min)/)))!;
    return Number(hours ?? 0) * 60 + Number(minutes ?? 0);
  };

  test("its item is offered for the page's header and footer, and stands where it is put", async () => {
    const settings = await openSettingsPage(app, "Customize", "Reader header & footer");
    await settings.getByRole("switch", { name: "Show header and footer" }).click();
    const hidden = settings.getByRole("list", { name: "Not shown" });
    await expect(hidden.getByRole("button", { name: "Time left in book", exact: true })).toBeVisible();
    await hidden.getByRole("button", { name: "Show Time left in chapter" }).click();
    await expect(
      settings
        .getByRole("list", { name: "Footer center" })
        .getByRole("button", { name: "Time left in chapter", exact: true }),
    ).toBeVisible();
    await closeSettings(app);
  });

  test("the contents say how long each chapter takes", async () => {
    await openBook(app, BOOKS.refactoring.title);
    const contents = await openReaderPanel(app, "Table of contents");
    const chapter = contents.getByRole("button", { name: CHAPTER_3 });
    // A book's text is taken out first, the first time.
    await expect(chapter).toHaveText(/\d+ min$/, { timeout: 60_000 });
    // The chapter is one file: how much of it each of its sections takes is not known, and not said.
    await goToChapter3(app);
    const sections = await openReaderPanel(app, "Table of contents");
    await expect(chapter).toHaveText(/\d+ min$/);
    // Unfolded already where the window is large enough for the first section to begin on the page in view.
    const fold = sections.getByRole("button", { name: /^(?:Expand|Collapse) Chapter 3/ });
    if ((await fold.getAttribute("aria-expanded")) !== "true") await fold.click();
    await expect(sections.getByRole("button", { name: /^Mysterious Name/ })).toHaveText("Mysterious Name");
    await closeReaderPanel(app, "Table of contents");
  });

  test("the foot of the page counts the chapter down as it is read", async () => {
    await goToChapter3(app);
    await expect(footer()).toHaveText(/(?:hr|min) left in chapter/, { timeout: 30_000 });
    const first = minutesIn(await footer().innerText());
    // Each page is there before the next is asked for: one still to come would close the contents opened after this.
    const page = () =>
      app
        .locator("foliate-view")
        .evaluate((view) => (view as HTMLElement & { renderer: { page: number } }).renderer.page);
    for (let turn = 0; turn < 6; turn++) {
      const before = await page();
      await app.keyboard.press("ArrowRight");
      await expect(async () => assert(await page()).toBe(before + 1)).toPass();
    }
    await expect(async () => {
      const later = minutesIn(await footer().innerText());
      assert(later).toBeLessThan(first);
      assert(later).toBeGreaterThan(0);
    }).toPass();
  });

  test("the times beside the contents can be switched off", async () => {
    const contents = await openReaderPanel(app, "Table of contents");
    const chapter = contents.getByRole("button", { name: CHAPTER_3 });
    await expect(chapter).toHaveText(/\d+ min$/);
    const page = await openPluginPage(app, NAME);
    await page.getByRole("switch", { name: "Times in the table of contents" }).click();
    await closeSettings(app);
    // The settings stand in the panel's place: it is opened again.
    const again = await openReaderPanel(app, "Table of contents");
    await expect(again.getByRole("button", { name: CHAPTER_3 })).toHaveText(/^Chapter 3\D*$/);
    await closeReaderPanel(app, "Table of contents");
  });

  test("the shelf says how much is left of a book being read, until it is asked not to", async () => {
    await backToShelf(app);
    const left = app.getByText(/^(?:\d+ hr )?(?:\d+ min )?left$/);
    await expect(coverOf(app, BOOKS.refactoring.title)).toBeVisible();
    await expect(left).toBeVisible();
    await app.getByRole("button", { name: "Shelf view" }).click();
    await app.getByRole("checkbox", { name: "Time left in book" }).click();
    await app.keyboard.press("Escape");
    await expect(left).toHaveCount(0);
  });
});
