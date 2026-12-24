import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { type DeviceApp, expect } from "@ahpx/understudy";
import { launchReadAwareOnAndroid, pressAndroidBack, swipeAndroidScreen, tapAndroidScreen } from "../mobile";
import { phoneSuite } from "../phone";
import { goTo, openPhoneSettings } from "../ui";

phoneSuite("the Android emulator", launchReadAwareOnAndroid, swipeAndroidScreen, async (app) => {
  const page = await app.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    scale: window.devicePixelRatio,
  }));
  const x = page.width / 2;
  await swipeAndroidScreen({ x, y: page.height * 0.7 }, { x, y: page.height * 0.4 }, page);
});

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
