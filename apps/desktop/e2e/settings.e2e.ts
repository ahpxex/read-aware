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
    await section("Appearance").click();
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

// A Windows app always gets the user's own display language (see `locale` in readaware.ts).
describe.skipIf(process.platform === "win32")("the first start", () => {
  // Portuguese has one catalog, Brazil's, which a system set to Portugal's gets too.
  for (const [system, lang, shelf] of [
    ["ko-KR", "ko", "서재"],
    ["pt-PT", "pt-BR", "Biblioteca"],
    ["it-IT", "it", "Libreria"],
  ] as const) {
    test(`speaks the system's language: ${system}`, async () => {
      const app = await launchReadAware({ locale: system });
      try {
        await expect(app.getByRole("button", { name: shelf, exact: true })).toBeVisible();
        await expect(app.locator("html")).toHaveAttribute("lang", lang);
      } finally {
        await app.close();
      }
    });
  }
});

describe("AI settings", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware();
  });
  afterAll(() => app?.close());

  const settings = () => app.getByRole("dialog", { name: "Settings" });
  const provider = () => settings().getByRole("combobox", { name: "AI Provider" });
  const model = () => settings().getByRole("textbox", { name: "Primary model" });

  async function openAiSettings() {
    await app.keyboard.press("ControlOrMeta+,");
    await settings().getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "AI" }).click();
    await expect(settings().getByRole("heading", { name: "AI", level: 1 })).toBeVisible();
  }

  async function chooseProvider(name: string) {
    await provider().click();
    await app.getByRole("option", { name, exact: true }).click();
    await expect(provider()).toContainText(name);
  }

  test("keep the model the reader chose, per provider, when the panel opens again and after a restart", async () => {
    await openAiSettings();
    await chooseProvider("Custom (OpenAI-compatible)");
    await settings().getByRole("textbox", { name: "Custom Base URL" }).fill("http://127.0.0.1:9/v1");
    await model().fill("reader-chosen-model");
    await model().blur();
    // Another provider has its own model; coming back finds this one's.
    await chooseProvider("OpenAI");
    await chooseProvider("Custom (OpenAI-compatible)");
    await expect(model()).toHaveValue("reader-chosen-model");
    await app.keyboard.press("Escape");
    await expect(settings()).toHaveCount(0);

    // Opening the panel loads the saved choice; it does not reset it to the provider's default.
    await openAiSettings();
    await expect(provider()).toContainText("Custom (OpenAI-compatible)");
    await expect(model()).toHaveValue("reader-chosen-model");
    await app.keyboard.press("Escape");

    app = await app.restart();
    await openAiSettings();
    await expect(provider()).toContainText("Custom (OpenAI-compatible)");
    await expect(model()).toHaveValue("reader-chosen-model");
    await expect(settings().getByRole("textbox", { name: "Custom Base URL" })).toHaveValue("http://127.0.0.1:9/v1");
  });
});

describe("Customize", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware();
  });
  afterAll(() => app?.close());

  const settings = () => app.getByRole("dialog", { name: "Settings" });
  const bar = () => settings().getByRole("list", { name: "Shelf header", exact: true });
  const more = () => settings().getByRole("list", { name: "Shelf header: More menu", exact: true });

  async function openCustomize() {
    await app.keyboard.press("ControlOrMeta+,");
    await settings()
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "Customize", exact: true })
      .click();
    await expect(settings().getByRole("heading", { name: "Customize", level: 1 })).toBeVisible();
  }

  test("the keyboard alone moves a shelf header item into its More menu, and the move survives a restart", async () => {
    await openCustomize();
    const search = bar().getByRole("button", { name: "Search", exact: true });
    await search.focus();
    await app.keyboard.press("Enter");
    await expect(app.getByRole("menuitem", { name: "Move right" })).toBeFocused();
    await app.keyboard.press("End");
    await expect(app.getByRole("menuitem", { name: "Move to the More menu" })).toBeFocused();
    await app.keyboard.press("Enter");

    const moved = more().getByRole("button", { name: "Search", exact: true });
    await expect(moved).toBeFocused();
    await expect(bar().getByRole("button", { name: "Search", exact: true })).toHaveCount(0);
    // The More menu's length depends on the plugins this instance runs, so only
    // the place's shape is checked; the editor's tests pin the exact numbers.
    await expect(app.getByText(/^Search moved to Shelf header: More menu, position \d+ of \d+\.$/)).toBeAttached();

    app = await app.restart();
    await openCustomize();
    await expect(more().getByRole("button", { name: "Search", exact: true })).toBeVisible();
    await expect(bar().getByRole("button", { name: "Search", exact: true })).toHaveCount(0);
  });
});
