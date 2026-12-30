import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  bookPage,
  closeSettings,
  goToChapter3,
  leaveReader,
  openBook,
  openSettings,
  readerPosition,
} from "./ui";

/** Settings that change what the app does next, checked by what it then does. */
describe("settings take effect", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(() => app?.close());

  const rebind = (label: string) => app.getByRole("button", { name: new RegExp(`^Rebind ${label}: `) });
  const page = async () => (await readerPosition(app)).page;
  const chapterHeading = () => bookPage(app).getByRole("heading", { name: /^Chapter 3\s*Bad Smells in Code$/ });

  test("a rebound shortcut works at once and the old keys stop", async () => {
    await openSettings(app, "Shortcuts");
    await rebind("Next page").click();
    await expect(rebind("Next page")).toContainText("Press the new keys");
    await app.keyboard.press("j");
    await expect(rebind("Next page")).toHaveText("J");
    await closeSettings(app);

    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    const start = await page();
    await app.keyboard.press("j");
    await expect(async () => assert(await page()).toBeGreaterThan(start)).toPass();
    // The key the shortcut had before turns no page any more; the previous page's key still does.
    await app.keyboard.press("ArrowRight");
    await app.keyboard.press("ArrowLeft");
    await expect(async () => assert(await page()).toBe(start)).toPass();
    await expect(chapterHeading()).toBeInViewport();
  });

  test("the app starts in the last book, at the page it was left on, once told to resume it", async () => {
    const left = await page();
    await leaveReader(app);
    const settings = await openSettings(app, "General");
    await settings
      .getByRole("group", { name: "When ReadAware opens, show" })
      .getByRole("button", { name: "Resume last book" })
      .click();
    await closeSettings(app);

    app = await app.restart();
    await expect(app.getByRole("navigation", { name: "Primary navigation" })).toHaveCount(0, { timeout: 20_000 });
    await expect(chapterHeading()).toBeInViewport({ timeout: 20_000 });
    await expect(async () => assert(await page()).toBe(left)).toPass();
  });

  test("the rebound shortcut survived the restart, and resetting it brings the default back", async () => {
    const start = await page();
    await app.keyboard.press("j");
    await expect(async () => assert(await page()).toBeGreaterThan(start)).toPass();
    const turned = await page();

    await openSettings(app, "Shortcuts");
    await app.getByRole("button", { name: "Reset Next page", exact: true }).click();
    await expect(app.getByRole("button", { name: "Reset Next page", exact: true })).toHaveCount(0);
    await closeSettings(app);
    await app.keyboard.press("ArrowRight");
    await expect(async () => assert(await page()).toBeGreaterThan(turned)).toPass();
  });
});
