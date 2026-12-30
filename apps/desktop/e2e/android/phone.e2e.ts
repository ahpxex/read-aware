import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { type DeviceApp, expect } from "@ahpx/understudy";
import {
  ANDROID_HOST,
  launchReadAwareOnAndroid,
  pressAndroidBack,
  swipeAndroidScreen,
  tapAndroidScreen,
} from "../mobile";
import { phoneSuite } from "../phone";
import { goTo, openPhoneSettings } from "../ui";

phoneSuite(
  "the Android emulator",
  launchReadAwareOnAndroid,
  swipeAndroidScreen,
  async (app) => {
    const page = await app.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      scale: window.devicePixelRatio,
    }));
    const x = page.width / 2;
    await swipeAndroidScreen({ x, y: page.height * 0.7 }, { x, y: page.height * 0.4 }, page);
  },
  ANDROID_HOST,
);

describe("Android's own controls", () => {
  let app: DeviceApp;
  beforeAll(async () => {
    app = await launchReadAwareOnAndroid();
  });
  afterAll(() => app?.close());

  test("Back leaves a settings page for the section list, then closes Settings", async () => {
    const settings = await openPhoneSettings(app, "Plugins");
    const sections = settings.getByRole("navigation", { name: "Settings sections" });
    await pressAndroidBack();
    await expect(sections).toBeVisible();
    await pressAndroidBack();
    await expect(settings).toHaveCount(0);
  });

  test("Back closes Settings over the notes' search, then the search, then leaves the page", async () => {
    await goTo(app, "Notes");
    await app.getByRole("button", { name: "Search highlights and notes" }).click();
    const field = app.getByRole("searchbox", { name: "Search highlights and notes" });
    await field.fill("by now");
    // The page's list is what the search left; its keyboard is not part of this.
    await field.evaluate((node) => (node as HTMLElement).blur());
    const settings = await openPhoneSettings(app, "Plugins");
    await pressAndroidBack();
    await pressAndroidBack();
    await expect(settings).toHaveCount(0);
    await expect(field).toHaveValue("by now");
    await pressAndroidBack();
    await expect(field).toHaveCount(0);
    const page = (name: string) =>
      app.getByRole("navigation", { name: "Primary navigation" }).getByRole("button", { name });
    await expect(page("Notes")).toHaveAttribute("aria-current", "page");
    await pressAndroidBack();
    await expect(page("Library")).toHaveAttribute("aria-current", "page");
  });

  test("the keyboard lifts what is typed into above it", async () => {
    // The window runs edge to edge, which opts it out of the system's resize
    // for the keyboard: a composer at the bottom sat behind the keyboard.
    await goTo(app, "Agent");
    const message = app.getByRole("textbox", { name: "Message" });
    await expect(message).toBeVisible();
    const page = await app.evaluate(() => ({ height: window.innerHeight, scale: window.devicePixelRatio }));
    const box = await message.boundingBox();
    assert(box).not.toBeNull();
    if (!box) return;
    await tapAndroidScreen({ x: box.x + box.width / 2, y: box.y + box.height / 2, scale: page.scale });
    await expect(message).toBeFocused();
    await expect(async () => {
      const height = await app.evaluate(() => window.innerHeight);
      assert(height).toBeLessThan(page.height - 150);
      const lifted = await message.boundingBox();
      assert((lifted?.y ?? Infinity) + (lifted?.height ?? 0)).toBeLessThanOrEqual(height);
    }).toPass();
    // Back puts the keyboard away, and the page gets its height back.
    await pressAndroidBack();
    await expect(async () => assert(await app.evaluate(() => window.innerHeight)).toBe(page.height)).toPass();
  });
});
