import { afterAll, beforeAll, describe } from "bun:test";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import {
  BUILT_IN_PLUGINS,
  closeSettings,
  openModelSettings,
  openPluginPage,
  openSettings,
  openSettingsPage,
  pageRow,
} from "./ui";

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

  test("lead from the app's look to the color of a book's page, by the mouse and by the keyboard", async () => {
    const link = settings().getByRole("button", { name: "Reading", exact: true }).last();
    const tab = (name: string) => settings().getByRole("tab", { name, exact: true });
    const title = settings().getByRole("heading", { name: "Reading", level: 1 });
    // The sentence names the choice under it, link and all.
    await expect(
      settings().getByRole("group", { name: "How the app looks. Page colors in books are set under Reading." }),
    ).toBeVisible();
    await link.click();
    await expect(title).toBeFocused();
    await expect(tab("Page")).toHaveAttribute("aria-selected", "true");
    // The rail opens the page where it starts.
    await section("Appearance").click();
    await section("Reading").click();
    await expect(tab("Text")).toHaveAttribute("aria-selected", "true");
    await section("Appearance").click();
    await link.focus();
    await app.keyboard.press("Enter");
    await expect(title).toBeFocused();
    await expect(tab("Page")).toHaveAttribute("aria-selected", "true");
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
    ["tr-TR", "tr", "Kitaplık"],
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
    await openModelSettings(app);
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

describe("the groups of a page", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware();
  });
  afterAll(() => app?.close());

  /** How many groups the page on screen has, and what those without a name say instead. */
  const groups = () =>
    app.evaluate(() => {
      const all = [...document.querySelectorAll<HTMLElement>("[role=dialog] section:has(> .bg-plate)")];
      return {
        count: all.length,
        unnamed: all
          .filter((group) => !group.hasAttribute("aria-labelledby"))
          .map((group) => group.innerText.slice(0, 60)),
      };
    });
  const expectNamed = async (page: string) => {
    const { count, unnamed } = await groups();
    // The title of a page with one group is that group's name.
    if (count > 1 && unnamed.length > 0) throw new Error(`${page} has a group without a name: ${unnamed.join(" | ")}`);
    return count;
  };

  test("each have a name where there are several", async () => {
    let seen = 0;
    for (const section of [
      "General",
      "Appearance",
      "Customize",
      "Shortcuts",
      "AI",
      "Account",
      "Data & Sync",
      "About",
    ]) {
      await openSettings(app, section);
      seen += await expectNamed(section);
      await closeSettings(app);
    }
    // Were the groups not found at all, none would lack a name.
    if (seen < 15) throw new Error(`Only ${seen} groups were found`);
  });

  test("each have a name on the built-in plugins' pages", async () => {
    for (const plugin of BUILT_IN_PLUGINS) {
      const settings = await openPluginPage(app, plugin);
      await expect(settings.getByRole("heading", { name: "Permissions", level: 2 })).toBeVisible();
      await expect(async () => {
        await expectNamed(plugin);
      }).toPass({ timeout: 5_000 });
      await closeSettings(app);
    }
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

  const openShelfHeader = () => openSettingsPage(app, "Customize", "Shelf header");

  const rail = (name: string) =>
    settings().getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name, exact: true });

  test("a page under a section is entered by its row and left for that row, by the mouse and by the keyboard", async () => {
    await openSettingsPage(app, "Customize", "Shelf header");
    // The rail goes on naming the section the page belongs to, which is not the page itself.
    await expect(rail("Customize")).toHaveAttribute("aria-current", "true");
    // The way back above the title, after the rail's entry of the same name.
    await settings().getByRole("button", { name: "Customize", exact: true }).last().click();
    await expect(settings().getByRole("heading", { name: "Customize", level: 1 })).toBeAttached();
    await expect(pageRow(settings(), "Shelf header")).toBeFocused();

    await app.keyboard.press("Enter");
    await expect(settings().getByRole("heading", { name: "Shelf header", level: 1 })).toBeVisible();
    // Closed on a page below, Settings opens on a section again where it is asked for one.
    await closeSettings(app);
    await openSettings(app, "About");
    await openSettingsPage(app, "About", "More diagnostics");
    await rail("About").click();
    await expect(settings().getByRole("button", { name: "More diagnostics", exact: true })).toBeVisible();
    await closeSettings(app);
  });

  test("the keyboard alone moves a shelf header item into its More menu, and the move survives a restart", async () => {
    await openShelfHeader();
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
    await openShelfHeader();
    await expect(more().getByRole("button", { name: "Search", exact: true })).toBeVisible();
    await expect(bar().getByRole("button", { name: "Search", exact: true })).toHaveCount(0);
  });
});
