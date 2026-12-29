/**
 * Image Background makes reader themes out of the reader's own pictures: a
 * picked image (answered through Understudy's stand-in) becomes a theme, the
 * theme becomes the page color, and the reader paints that picture
 * behind the page.
 */
import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { writePng } from "./images";
import { launchReadAware } from "./readaware";
import { BOOKS, backToShelf, closeSettings, openBook, openPluginPage } from "./ui";

const PICTURE = { width: 320, height: 200 };

describe("the Image Background plugin", () => {
  let app: LaunchedApp;
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-background-"));
  const picture = writePng(join(files, "Harbour.png"), PICTURE.width, PICTURE.height, [60, 110, 150]);
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(async () => {
    await app?.close();
    rmSync(files, { recursive: true, force: true });
  });

  /** The picture the reader paints behind the page, or null without one: its natural width. */
  const readerBackgroundWidth = () =>
    app.evaluate(async () => {
      const layer = document.querySelector<HTMLElement>(".bg-cover.bg-center");
      const url = layer?.style.backgroundImage.match(/^url\("(.+)"\)$/)?.[1];
      if (!url) return null;
      const image = new Image();
      image.src = url;
      await image.decode();
      return image.naturalWidth;
    });

  test("turns a picture into a reader theme, paints it behind the page, and deletes it", async () => {
    let page = await openPluginPage(app, "Image Background");
    await expect(page.getByText(/^No image themes yet\./)).toBeVisible();

    await app.standIns.queue("dialog.open", [picture]);
    await page.getByRole("button", { name: "New theme", exact: true }).click();
    const { request } = await app.standIns.waitForRequest("dialog.open");
    assert(request.filters?.[0]?.extensions).toContain("png");
    await expect(page.getByText("New image theme", { exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Theme name" })).toHaveValue("Harbour");
    await page.getByRole("button", { name: "Save and use", exact: true }).click();
    await expect(app.getByRole("status").filter({ hasText: "Your pages now use “Harbour”" })).toBeVisible();

    const theme = page.getByRole("button", { name: /^Harbour/ });
    await expect(theme).toBeVisible();
    await expect(theme).toContainText("In use");
    await expect(page.getByRole("combobox", { name: "Page color" })).toHaveText("Harbour");

    // Another page color, and back from the theme's own page.
    await page.getByRole("combobox", { name: "Page color" }).click();
    await app.getByRole("listbox").getByRole("option", { name: "Cream", exact: true }).click();
    await expect(theme).not.toContainText("In use");
    await theme.click();
    await page.getByRole("button", { name: "Use this theme" }).click();
    await expect(theme).toContainText("In use");
    await closeSettings(app);

    await openBook(app, BOOKS.refactoring.title);
    await expect(async () => assert(await readerBackgroundWidth()).toBe(PICTURE.width)).toPass();
    await backToShelf(app);

    page = await openPluginPage(app, "Image Background");
    await page.getByRole("button", { name: /^Harbour/ }).click();
    await page.getByRole("button", { name: "More actions" }).click();
    await app.getByRole("menuitem", { name: "Delete theme" }).click();
    await expect(app.getByRole("status").filter({ hasText: "Theme deleted" })).toBeVisible();
    await expect(page.getByText(/^No image themes yet\./)).toBeVisible();
    // The page color it was stays chosen, as a theme no longer offered.
    await expect(page.getByRole("combobox", { name: "Page color" })).toHaveText("Current theme (unavailable)");
    await closeSettings(app);

    await openBook(app, BOOKS.refactoring.title);
    await expect(async () => assert(await readerBackgroundWidth()).toBeNull()).toPass();
    await backToShelf(app);
  });
});
