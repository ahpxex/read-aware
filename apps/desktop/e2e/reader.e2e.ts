import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { join } from "node:path";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware, REPO_ROOT } from "./readaware";

const BOOK = join(REPO_ROOT, "packages/agent/fixtures/karamazov.epub");

describe("reading an imported book", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOK] });
  });
  afterAll(() => app?.close());

  test("the shelf lists the book", async () => {
    await expect(app.getByRole("button", { name: /^卡拉马佐夫兄弟.* cover$/ })).toBeVisible();
  });

  test("opens the book and turns pages with the keyboard", async () => {
    await app.getByRole("button", { name: /^卡拉马佐夫兄弟.* cover$/ }).click();
    // foliate-js renders the book in an iframe inside closed shadow roots.
    const page = app.locator("iframe").frame();
    const cover = page.getByRole("img", { name: "cover" });
    await expect(cover).toBeInViewport({ timeout: 20_000 });
    // The image arrives from the book file through the native resource scheme.
    await expect(async () => {
      const image = await cover.evaluate((element) => {
        const img = element as HTMLImageElement;
        return { complete: img.complete, width: img.naturalWidth, src: img.currentSrc };
      });
      assert(image.complete).toBe(true);
      assert(image.width).toBeGreaterThan(0);
      assert(image.src).toContain("rablob");
    }).toPass();

    const foreword = page.getByRole("heading", { name: "作者的话" });
    // The cover, then the title page, then the author's foreword.
    await app.keyboard.press("ArrowRight");
    await expect(cover).not.toBeInViewport();
    await expect(foreword).not.toBeInViewport();
    await app.keyboard.press("ArrowRight");
    await expect(foreword).toBeInViewport();

    await app.keyboard.press("ArrowLeft");
    await expect(foreword).not.toBeInViewport();
  });

  test("captures the reader", async () => {
    const png = await app.screenshot();
    // PNG signature and a full-resolution frame of the 1280 x 800 viewport.
    assert(Array.from(png.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const view = new DataView(png.buffer, png.byteOffset);
    const { scaleFactor } = await app.viewport();
    assert(view.getUint32(16)).toBe(1280 * scaleFactor);
    assert(view.getUint32(20)).toBe(800 * scaleFactor);
  });
});
