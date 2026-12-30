import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, type Locator } from "@ahpx/understudy";
import { connectModel } from "./ai";
import { copiedTexts } from "./clipboard";
import { FAKE_MODEL_ID, FakeModel } from "./fake-model";
import { FakeWeb } from "./fake-web";
import { launchReadAware, raBinary, REPO_ROOT, run } from "./readaware";
import {
  BOOKS,
  closeSettings,
  coverOf,
  goToChapter3,
  leaveReader,
  openBook,
  openPluginPage,
  openSettings,
  readerPosition,
} from "./ui";

/** Presses the switch and waits until it shows the other state. */
async function flip(settings: Locator, name: string): Promise<void> {
  const control = settings.getByRole("switch", { name, exact: true });
  const before = await control.getAttribute("aria-checked");
  await control.click();
  await expect(control).toHaveAttribute("aria-checked", before === "true" ? "false" : "true");
}

async function choose(app: App, settings: Locator, select: string, option: string): Promise<void> {
  await settings.getByRole("combobox", { name: select }).click();
  await app.getByRole("option", { name: option, exact: true }).click();
  await expect(settings.getByRole("combobox", { name: select })).toContainText(option);
}

const pressed = (settings: Locator, group: string, name: string) =>
  settings.getByRole("group", { name: group, exact: true }).getByRole("button", { name, exact: true });

async function press(settings: Locator, group: string, name: string): Promise<void> {
  await pressed(settings, group, name).click();
  await expect(pressed(settings, group, name)).toHaveAttribute("aria-pressed", "true");
}

/** Leaves the "Launch at startup" switch alone: it changes the machine the tests run on. */
const GENERAL_SWITCHES = ["Keep running in the background", "Open book files with ReadAware"];
const ABOUT_SWITCHES = [
  "Automatically check for updates",
  "Show the “what’s new” notice after updates",
  "Ask to send a report after a crash",
];
const AI_SWITCHES = ["Build long-term memory"];

describe("what is chosen in Settings is kept", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware();
  });
  afterAll(() => app?.close());

  const states = async (settings: Locator, names: string[]) =>
    Object.fromEntries(
      await Promise.all(
        names.map(async (name) => [
          name,
          await settings.getByRole("switch", { name, exact: true }).getAttribute("aria-checked"),
        ]),
      ),
    ) as Record<string, string>;
  const flipped = (before: Record<string, string>) =>
    Object.fromEntries(Object.entries(before).map(([name, state]) => [name, state === "true" ? "false" : "true"]));

  const openAdvanced = async () => {
    const settings = await openSettings(app, "AI");
    const advanced = settings.getByRole("button", { name: "Advanced settings", exact: true });
    if ((await advanced.getAttribute("aria-expanded")) !== "true") await advanced.click();
    await expect(settings.getByRole("textbox", { name: "Search API key" })).toBeVisible();
    return settings;
  };

  test("every switch of General, AI and About turns, and stays turned after a restart", async () => {
    let settings = await openSettings(app, "General");
    const general = await states(settings, GENERAL_SWITCHES);
    for (const name of GENERAL_SWITCHES) await flip(settings, name);
    settings = await openSettings(app, "AI");
    const ai = await states(settings, AI_SWITCHES);
    for (const name of AI_SWITCHES) await flip(settings, name);
    await press(settings, "While a reply is written", "Scroll along");
    settings = await openSettings(app, "About");
    const about = await states(settings, ABOUT_SWITCHES);
    for (const name of ABOUT_SWITCHES) await flip(settings, name);
    await closeSettings(app);

    app = await app.restart();
    settings = await openSettings(app, "General");
    assert(await states(settings, GENERAL_SWITCHES)).toEqual(flipped(general));
    settings = await openSettings(app, "About");
    assert(await states(settings, ABOUT_SWITCHES)).toEqual(flipped(about));
    settings = await openSettings(app, "AI");
    assert(await states(settings, AI_SWITCHES)).toEqual(flipped(ai));
    await expect(pressed(settings, "While a reply is written", "Scroll along")).toHaveAttribute("aria-pressed", "true");
    // Back to what they were, from the state a restart read.
    for (const name of AI_SWITCHES) await flip(settings, name);
    assert(await states(settings, AI_SWITCHES)).toEqual(ai);
    await press(settings, "While a reply is written", "Stay at its start");
    await closeSettings(app);
  });

  test("the command-line tool is installed from General, reads this library, and is removed", async () => {
    const settings = await openSettings(app, "General");
    // An isolated instance installs into its own home (its own registry key on Windows).
    await settings.getByRole("button", { name: "Install", exact: true }).click();
    await expect(settings.getByRole("button", { name: "Remove", exact: true })).toBeVisible();
    const { home, dataDir } = app.profile;
    const link = { darwin: "usr/local/bin/ra", linux: ".local/bin/ra" }[process.platform as string];
    const ra = link ? join(home, link) : raBinary();
    assert(JSON.parse(await run([ra, "--data-dir", dataDir, "--json", "books", "list"], REPO_ROOT))).toEqual({
      books: [],
    });

    await settings.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(settings.getByRole("button", { name: "Install", exact: true })).toBeVisible();
    if (link) assert(existsSync(ra)).toBe(false);
    await closeSettings(app);
  });

  test("e-ink mode and reduced motion dress the whole app at once", async () => {
    const settings = await openSettings(app, "Appearance");
    const root = app.locator("html");
    // A computer that asks for less motion itself, as CI's do, is heeded whatever the switch says.
    const system = await app.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
    const expectSystemMotion = () =>
      system
        ? expect(root).toHaveAttribute("data-motion", "reduced")
        : expect(root).not.toHaveAttribute("data-motion", "reduced");
    await expectSystemMotion();
    await flip(settings, "Reduce motion");
    await expect(root).toHaveAttribute("data-motion", "reduced");
    await flip(settings, "Reduce motion");
    await expectSystemMotion();
    await flip(settings, "E-ink mode");
    await expect(root).toHaveAttribute("data-eink");
    // E-ink brings its own: there is nothing left to choose.
    await expect(settings.getByRole("switch", { name: "Reduce motion" })).toBeDisabled();
    await flip(settings, "E-ink mode");
    await expect(root).not.toHaveAttribute("data-eink");
    await closeSettings(app);
  });

  test("the type of chats and notes follows the books until it gets its own", async () => {
    let settings = await openSettings(app, "Appearance");
    const answer = () => settings.getByText(/^That the reform began as improvisation/);
    const size = () =>
      answer().evaluate((element) => Number.parseFloat(getComputedStyle(element as HTMLElement).fontSize));
    const leading = () =>
      answer().evaluate((element) => {
        const style = getComputedStyle(element as HTMLElement);
        return Number.parseFloat(style.lineHeight) / Number.parseFloat(style.fontSize);
      });
    await flip(settings, "Follow the reading settings");
    const before = { size: await size(), leading: await leading() };
    await settings.getByRole("button", { name: "Larger text" }).click();
    await expect(async () => assert(await size()).toBeGreaterThan(before.size)).toPass();
    await settings.getByRole("button", { name: "Smaller text" }).click();
    await expect(async () => assert(await size()).toBe(before.size)).toPass();
    await press(settings, "Line spacing", "Relaxed");
    await expect(async () => assert(await leading()).toBeGreaterThan(before.leading)).toPass();
    const relaxed = await leading();
    await closeSettings(app);

    app = await app.restart();
    settings = await openSettings(app, "Appearance");
    await expect(settings.getByRole("switch", { name: "Follow the reading settings" })).not.toBeChecked();
    assert(await leading()).toBeCloseTo(relaxed, 2);
    await closeSettings(app);
  });

  test("a custom model's limits, its separate fast model and the thinking of both are kept", async () => {
    let settings = await openSettings(app, "AI");
    await choose(app, settings, "AI Provider", "Custom (OpenAI-compatible)");
    await settings.getByRole("textbox", { name: "Custom Base URL" }).fill("http://127.0.0.1:9/v1");
    await choose(app, settings, "API format", "Responses (/responses)");
    const key = settings.getByRole("textbox", { name: "API Key", exact: true });
    await key.fill("sk-kept");
    await expect(key).toHaveAttribute("type", "password");
    await settings.getByRole("button", { name: "Show", exact: true }).first().click();
    await expect(key).toHaveAttribute("type", "text");
    await settings.getByRole("textbox", { name: "Primary model" }).fill("slow-one");
    settings = await openAdvanced();
    await flip(settings, "Model supports thinking");
    const limit = settings.getByLabel("Maximum output tokens").first();
    await limit.fill("4096");
    await limit.blur();
    await flip(settings, "Use a separate Fast model");
    await settings.getByRole("textbox", { name: "Fast model" }).fill("quick-one");
    await settings.getByRole("textbox", { name: "Fast model" }).blur();
    await choose(app, settings, "Smart model thinking", "High");
    await choose(app, settings, "Fast model thinking", "Low");
    await closeSettings(app);

    app = await app.restart();
    settings = await openAdvanced();
    await expect(settings.getByRole("combobox", { name: "API format" })).toContainText("Responses");
    await expect(settings.getByRole("textbox", { name: "API Key", exact: true })).toHaveValue("sk-kept");
    await expect(settings.getByRole("textbox", { name: "Primary model" })).toHaveValue("slow-one");
    await expect(settings.getByRole("switch", { name: "Model supports thinking" })).toBeChecked();
    await expect(settings.getByLabel("Maximum output tokens").first()).toHaveValue("4096");
    await expect(settings.getByRole("textbox", { name: "Fast model" })).toHaveValue("quick-one");
    await expect(settings.getByRole("combobox", { name: "Smart model thinking" })).toContainText("High");
    await expect(settings.getByRole("combobox", { name: "Fast model thinking" })).toContainText("Low");
    await closeSettings(app);
  });

  test("OpenRouter's routing and the search provider's key are kept", async () => {
    let settings = await openSettings(app, "AI");
    await choose(app, settings, "AI Provider", "OpenRouter");
    settings = await openAdvanced();
    await choose(app, settings, "Upstream sorting", "Lowest price first");
    const order = settings.getByRole("textbox", { name: "Preferred upstreams" });
    await order.fill("coreweave, deepinfra");
    await order.blur();
    await flip(settings, "Fall back to other upstreams when preferred ones are unavailable");
    await choose(app, settings, "Search provider", "Brave");
    const key = settings.getByRole("textbox", { name: "Search API key" });
    await key.fill("brave-key");
    await key.blur();
    await expect(settings.getByRole("button", { name: "Test connection", exact: true })).toBeEnabled();
    await flip(settings, "Allow web search");
    await closeSettings(app);

    app = await app.restart();
    settings = await openAdvanced();
    await expect(settings.getByRole("combobox", { name: "Upstream sorting" })).toContainText("Lowest price first");
    await expect(settings.getByRole("textbox", { name: "Preferred upstreams" })).toHaveValue("coreweave, deepinfra");
    await expect(
      settings.getByRole("switch", { name: "Fall back to other upstreams when preferred ones are unavailable" }),
    ).not.toBeChecked();
    await expect(settings.getByRole("combobox", { name: "Search provider" })).toContainText("Brave");
    await expect(settings.getByRole("textbox", { name: "Search API key" })).toHaveValue("brave-key");
    await expect(settings.getByRole("switch", { name: "Allow web search" })).not.toBeChecked();
    await closeSettings(app);
  });

  test("a plugin's command takes a shortcut, gives it back, and all are reset at once", async () => {
    const settings = await openSettings(app, "Shortcuts");
    const rebind = (label: string) => settings.getByRole("button", { name: new RegExp(`^Rebind ${label}: `) });
    const record = async (label: string, keys: string) => {
      await rebind(label).click();
      await expect(rebind(label)).toContainText("Press a shortcut…");
      await app.keyboard.press(keys);
    };
    await record("Dictionary: saved words", "ControlOrMeta+Shift+Y");
    await expect(rebind("Dictionary: saved words")).toContainText("Y");
    await closeSettings(app);
    await app.keyboard.press("ControlOrMeta+Shift+Y");
    const words = app.getByRole("dialog", { name: "Dictionary" });
    await expect(words).toContainText("No saved words yet.");
    await words.getByRole("button", { name: "Close" }).click();
    await expect(words).toHaveCount(0);

    await openSettings(app, "Shortcuts");
    await settings.getByRole("button", { name: "Reset Dictionary: saved words" }).click();
    await expect(rebind("Dictionary: saved words")).toHaveText("Not set");

    // Escape leaves a shortcut as it was.
    await rebind("Next chapter").click();
    await app.keyboard.press("Escape");
    await expect(rebind("Next chapter")).toHaveText("]");
    await record("Next chapter", "g");
    await record("Previous chapter", "f");
    await expect(rebind("Next chapter")).toHaveText("G");
    await settings.getByRole("button", { name: "Reset all to defaults" }).click();
    await expect(rebind("Next chapter")).toHaveText("]");
    await expect(rebind("Previous chapter")).toHaveText("[");
    await closeSettings(app);
  });

  test("the shortcut of a plugin turned off is listed apart, where it is dropped", async () => {
    const settings = await openSettings(app, "Shortcuts");
    const words = settings.getByRole("button", { name: /^Rebind Dictionary: saved words: / });
    await words.click();
    await app.keyboard.press("ControlOrMeta+Shift+Y");
    await expect(words).toContainText("Y");
    await closeSettings(app);
    await openSettings(app, "Plugins");
    await flip(settings, "Enable Dictionary");
    await closeSettings(app);
    await openSettings(app, "Shortcuts");
    await expect(settings.getByText("Unavailable commands")).toBeVisible();
    await expect(words).toHaveCount(0);
    await settings.getByRole("button", { name: /^Reset .*dictionary/ }).click();
    await expect(settings.getByText("Unavailable commands")).toHaveCount(0);
    await closeSettings(app);
    await openSettings(app, "Plugins");
    await flip(settings, "Enable Dictionary");
    await closeSettings(app);
    await openSettings(app, "Shortcuts");
    await expect(words).toHaveText("Not set");
    await closeSettings(app);
  });

  test("the bars and the page's header and footer go back to their own layout", async () => {
    const settings = await openSettings(app, "Customize");
    const more = settings.getByRole("list", { name: "Shelf header: More menu", exact: true });
    const search = settings
      .getByRole("list", { name: "Shelf header", exact: true })
      .getByRole("button", { name: "Search", exact: true });
    await search.focus();
    await app.keyboard.press("Enter");
    await app.getByRole("menuitem", { name: "Move to the More menu" }).click();
    await expect(more.getByRole("button", { name: "Search", exact: true })).toBeVisible();
    // The groups of a settings page have no role of their own.
    const group = (title: string) =>
      settings.locator("section").filter({ has: app.getByRole("heading", { name: title, exact: true }) });
    const reset = (title: string) => group(title).getByRole("button", { name: "Reset to defaults" });
    // Nothing else is arranged, so nothing else offers a way back.
    await expect(settings.getByRole("button", { name: "Reset to defaults" })).toHaveCount(1);
    await reset("Shelf header").click();
    await expect(reset("Shelf header")).toHaveCount(0);
    await expect(search).toBeVisible();
    await expect(more.getByRole("button", { name: "Search", exact: true })).toHaveCount(0);

    await flip(settings, "Show header and footer");
    const hide = settings.getByRole("button", { name: "Hide Chapter title" });
    const show = settings.getByRole("button", { name: "Show Chapter title" });
    await hide.click();
    await expect(show).toBeVisible();
    await expect(hide).toHaveCount(0);
    await reset("Reader header & footer").click();
    await expect(hide).toBeVisible();
    await closeSettings(app);
  });

  test("a search key is shown only when asked", async () => {
    const settings = await openAdvanced();
    const key = settings.getByRole("textbox", { name: "Search API key" });
    await key.fill("a-secret");
    await expect(key).toHaveAttribute("type", "password");
    const shows = settings.getByRole("button", { name: "Show", exact: true });
    await shows.last().click();
    await expect(key).toHaveAttribute("type", "text");
    await settings.getByRole("button", { name: "Hide", exact: true }).click();
    await expect(key).toHaveAttribute("type", "password");
    await closeSettings(app);
  });
});

describe("Settings that reach outside the window", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(() => app?.close());

  test("taps at the sides of the page turn it, as far in as the chosen width", async () => {
    let settings = await openSettings(app, "Reading");
    await settings.getByRole("tab", { name: "Controls" }).click();
    await press(settings, "Tap to Turn", "Left back, right forward");
    await press(settings, "Tap Zone Width", "Wide");
    await flip(settings, "Smart selection");
    await closeSettings(app);

    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    const page = async () => (await readerPosition(app)).page;
    const start = await page();
    /** Taps beside the text, at a share of the window's width. */
    const tapAt = async (share: number) => {
      const view = app.locator("foliate-view");
      const { width, height } = await view.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return { width: box.width, height: box.height };
      });
      await view.click({ position: { x: width * share, y: height / 2 } });
    };
    // With the controls showing, a tap would only put them away.
    const tapPage = async (share: number) => {
      const back = app.getByRole("button", { name: "Back to shelf" });
      if (await back.isVisible()) await app.keyboard.press(" ");
      await expect(back).toBeHidden();
      await tapAt(share);
    };
    await tapPage(0.97);
    await expect(async () => assert(await page()).toBeGreaterThan(start)).toPass();
    await tapPage(0.03);
    await expect(async () => assert(await page()).toBe(start)).toPass();

    await leaveReader(app);
    settings = await openSettings(app, "Reading");
    await settings.getByRole("tab", { name: "Controls" }).click();
    await press(settings, "Tap to Turn", "Off");
    await expect(pressed(settings, "Tap Zone Width", "Wide")).toBeDisabled();
    await closeSettings(app);
  });

  test("the local API answers with the copied connection only, until its token is reset or it is turned off", async () => {
    const settings = await openSettings(app, "AI");
    await flip(settings, "Allow other AI apps to read ReadAware");
    await expect(settings.getByText("Running · Keep ReadAware open while connected.")).toBeVisible();
    const connection = async () => {
      await copiedTexts(app);
      await settings.getByRole("button", { name: "Copy connection" }).click();
      await expect(async () =>
        assert((await app.evaluate(() => (window as never as { __copied__: string[] }).__copied__)).length).toBe(1),
      ).toPass();
      const [copied = ""] = await copiedTexts(app);
      const value = (name: string) => copied.match(new RegExp(`${name}='([^']+)'`))?.[1] ?? "";
      return { url: value("READAWARE_API_URL"), token: value("READAWARE_API_TOKEN") };
    };
    const ask = (url: string, token: string) =>
      fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${token}` } });

    const first = await connection();
    assert((await ask(first.url, first.token)).status).toBe(200);
    assert((await ask(first.url, "someone-else")).status).toBe(401);

    await settings.getByRole("button", { name: "Reset access token" }).click();
    await expect(app.getByText("Access token reset.", { exact: false }).first()).toBeVisible();
    const second = await connection();
    assert(second.token).not.toBe(first.token);
    assert((await ask(second.url, first.token)).status).toBe(401);
    assert((await ask(second.url, second.token)).status).toBe(200);

    await settings.getByRole("button", { name: "Copy installation prompt" }).click();
    await expect(app.getByText("Installation prompt copied.").first()).toBeVisible();
    assert((await copiedTexts(app)).join()).toContain("Install the ReadAware skill");
    await app.standIns.queue("opener.url", true);
    await settings.getByRole("button", { name: "View Skill on GitHub" }).click();
    const { request } = await app.standIns.waitForRequest("opener.url");
    assert((request as { url: string }).url).toStartWith("https://github.com/");

    await flip(settings, "Allow other AI apps to read ReadAware");
    await expect(async () => assert(ask(second.url, second.token)).rejects.toThrow()).toPass();
    await closeSettings(app);
  });

  test("the data and log folders are shown where they are", async () => {
    let settings = await openSettings(app, "Data & Sync");
    await app.standIns.queue("opener.reveal", true);
    await settings.getByRole("button", { name: "Reveal", exact: true }).first().click();
    const data = await app.standIns.waitForRequest("opener.reveal");
    assert((data.request as { path: string }).path).toBe(app.profile.dataDir);
    settings = await openSettings(app, "About");
    await app.standIns.queue("opener.reveal", true);
    await settings.getByRole("button", { name: "Reveal", exact: true }).click();
    const logs = await app.standIns.waitForRequest("opener.reveal");
    assert(existsSync((logs.request as { path: string }).path)).toBe(true);
    await closeSettings(app);
  });

  test("checking the library finds nothing to repair", async () => {
    const settings = await openSettings(app, "About");
    await settings.getByRole("button", { name: "Check", exact: true }).click();
    const report = app.getByRole("dialog", { name: "Check and repair your library" });
    await expect(report).toContainText("Your library is fine. Nothing needs repairing.");
    await report.getByRole("button", { name: "Done" }).click();
    await expect(report).toHaveCount(0);
    await closeSettings(app);
  });

  test("deleting all data asks for the word, and leaves an empty library that takes books again", async () => {
    let settings = await openSettings(app, "Data & Sync");
    await settings.getByRole("button", { name: "Delete all data" }).click();
    let confirm = app.getByRole("dialog", { name: "Delete all data?" });
    await expect(confirm.getByRole("button", { name: "Delete all data" })).toBeDisabled();
    await confirm.getByRole("textbox").fill("DELETE");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    await closeSettings(app);
    await expect(coverOf(app, BOOKS.refactoring.title)).toBeVisible();

    settings = await openSettings(app, "Data & Sync");
    await settings.getByRole("button", { name: "Delete all data" }).click();
    confirm = app.getByRole("dialog", { name: "Delete all data?" });
    // What was typed the last time is not armed again.
    await expect(confirm.getByRole("button", { name: "Delete all data" })).toBeDisabled();
    await confirm.getByRole("textbox").fill("DELETE");
    await confirm.getByRole("button", { name: "Delete all data" }).click();
    await expect(app.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });
    await expect(app.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();
    await expect(coverOf(app, BOOKS.refactoring.title)).toHaveCount(0);

    app = await app.restart();
    await expect(coverOf(app, BOOKS.refactoring.title)).toHaveCount(0);
    await app.standIns.queue("dialog.open", [BOOKS.refactoring.file]);
    await app.getByRole("button", { name: "Import", exact: true }).first().click();
    await expect(coverOf(app, BOOKS.refactoring.title)).toBeVisible({ timeout: 20_000 });
  });
});

describe("what Settings sends away or hands to a plugin", () => {
  let app: LaunchedApp;
  const relay = FakeWeb.start();
  const model = FakeModel.start();
  beforeAll(async () => {
    app = await launchReadAware({ relay: new URL(relay.url("/")).origin, errors: [/report/] });
  });
  afterAll(async () => {
    await app?.close();
    await Promise.all([relay.stop(), model.stop()]);
  });

  test("a report is sent once it was looked over, and says so when it could not be", async () => {
    let up = false;
    relay.route("POST /v1/report", () =>
      up ? Response.json({ ok: true, reportId: "receipt-42" }) : new Response("{}", { status: 503 }),
    );
    const settings = await openSettings(app, "About");
    const open = settings.getByRole("button", { name: "Send report…" });
    const dialog = app.getByRole("dialog", { name: "Send a report" });
    await open.click();
    await expect(dialog.getByText("This is everything in the report.")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    assert(relay.requested("/v1/report")).toEqual([]);

    await open.click();
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect(app.getByText(/^The report couldn’t be sent\./)).toBeVisible();
    up = true;
    await expect(async () => {
      if (!(await dialog.isVisible())) await open.click();
      await dialog.getByRole("button", { name: "Send", exact: true }).click({ timeout: 2_000 });
      await expect(dialog.getByText("receipt-42")).toBeVisible({ timeout: 5_000 });
    }).toPass();
    assert(JSON.parse(relay.requested("/v1/report").at(-1)!.body)).toMatchObject({
      platform: assert.any(String),
      bundle: { plugins: assert.any(Array) },
    });
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
    await closeSettings(app);
  });

  test("a plugin's own model leads to AI settings without one, and is chosen apart from the app's", async () => {
    await openPluginPage(app, "Dictionary");
    const page = () => app.getByRole("dialog", { name: "Settings" });
    const separate = () => page().getByRole("switch", { name: "Use a separate model" });
    const own = () => page().getByRole("textbox", { name: "Model", exact: true });
    await page().getByRole("button", { name: "Open AI settings" }).click();
    await expect(page().getByRole("heading", { name: "AI", level: 1 })).toBeVisible();
    await closeSettings(app);
    await connectModel(app, model);

    await openPluginPage(app, "Dictionary");
    await expect(separate()).not.toBeChecked();
    await separate().click();
    await expect(separate()).toBeChecked();
    // Turned on, it goes on with the model in use until another is chosen.
    await expect(own()).toHaveValue(FAKE_MODEL_ID);
    await own().fill("word-expert");
    await own().blur();
    await closeSettings(app);

    app = await app.restart();
    await openPluginPage(app, "Dictionary");
    await expect(own()).toHaveValue("word-expert");
    await separate().click();
    await expect(own()).toHaveCount(0);
    await expect(page().getByText(`Uses the app’s Fast model: ${FAKE_MODEL_ID}`)).toBeVisible();
    await closeSettings(app);
  });
});
