import { afterAll, beforeAll, describe, test } from "bun:test";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import { closeSettings, openSettings } from "./ui";

describe("the Editorial Themes plugin", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware();
  });
  afterAll(() => app?.close());

  test("dresses the app in an editorial theme", async () => {
    const settings = await openSettings(app, "Appearance");
    await settings.getByRole("button", { name: "Gutenberg", exact: true }).click();
    await expect(settings.getByRole("button", { name: "Gutenberg", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(app.locator("html")).toHaveAttribute("data-skin", "plugin:editorial-themes:gutenberg");
    await settings.getByRole("button", { name: "System", exact: true }).click();
    await expect(app.locator("html[data-skin]")).toHaveCount(0);
    await closeSettings(app);
  });
});
