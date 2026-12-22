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

  // Understudy 0.2 captures on macOS only; 0.3 brings Linux and Windows, and removes this condition.
  test.skipIf(process.platform !== "darwin")("captures the reader", async () => {
    const png = await app.screenshot();
    // PNG signature and a full-resolution frame of the viewport. That is
    // 1280 x 800 unless the screen is smaller: the window cannot be taller
    // than the screen (a CI runner's is), so compare with what the window has.
    assert(Array.from(png.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const view = new DataView(png.buffer, png.byteOffset);
    const { width, height, scaleFactor } = await app.viewport();
    assert(view.getUint32(16)).toBe(width * scaleFactor);
    assert(view.getUint32(20)).toBe(height * scaleFactor);
  });
});
