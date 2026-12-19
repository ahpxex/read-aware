import { afterAll, beforeAll, describe, test } from "bun:test";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";

describe("settings", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware();
  });
  afterAll(() => app?.close());

  const settings = () => app.getByRole("dialog", { name: "Settings" });
  const section = (name: string) =>
    settings().getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name, exact: true });

  test("open with the keyboard shortcut and close with Escape", async () => {
    await app.keyboard.press("ControlOrMeta+,");
    await expect(settings().getByRole("heading", { name: "General", level: 1 })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(settings()).toHaveCount(0);
  });

  test("switch the app between light and dark", async () => {
    const root = app.locator("html");
    await app.getByRole("button", { name: "Settings", exact: true }).click();
    await section("Theme").click();
    await expect(settings().getByRole("heading", { name: "Appearance", level: 1 })).toBeVisible();
    await settings().getByRole("button", { name: "Dark", exact: true }).click();
    await expect(root).toHaveAttribute("data-theme", "dark");
    await settings().getByRole("button", { name: "Light", exact: true }).click();
    await expect(root).toHaveAttribute("data-theme", "light");
    await settings().getByRole("button", { name: "Dark", exact: true }).click();
    await expect(root).toHaveAttribute("data-theme", "dark");
  });

  test("switch the interface language", async () => {
    await section("General").click();
    await settings().getByRole("combobox", { name: "Language" }).click();
    await app.getByRole("option", { name: "简体中文" }).click();
    await expect(app.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "书架" })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(app.getByRole("dialog")).toHaveCount(0);
  });

  test("keep the language and theme across a restart", async () => {
    app = await app.restart();
    await expect(app.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "笔记" })).toBeVisible();
    await expect(app.locator("html")).toHaveAttribute("data-theme", "dark");
  });
});
