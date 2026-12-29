/**
 * Takes the screens the pictures are drawn from, each in an app of its own with
 * only the made books in it: `bun capture.ts <screen> <language>...`. The
 * tablet and the phones need their app built first (prepareIos and
 * prepareAndroid in apps/desktop/e2e/mobile.ts), the Mac's `prepare` of
 * readaware.ts. Raw captures go to the work directory, by language.
 */
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import type { PluginLocalizedText } from "../../../packages/plugin-types/src";
import { sentenceReaderCopy } from "../../../plugins/sentence-reader/src/copy";
import { makeBooks } from "./books";
import { drawCovers } from "./covers";
import { epub, strFromU8, unzipSync } from "./epub";
import { type Page, SCENES, type Scenes } from "./scenes";
import { SHELVES } from "./shelves";
import { shelf, work } from "./sources";

process.env.UNDERSTUDY_PREPARED ??= "1";
const [screen, ...languages] = process.argv.slice(2) as [string, ...string[]];
if (screen.endsWith("tablet")) process.env.READAWARE_E2E_IOS_DEVICE ??= "iPad Pro 11-inch (M4)";
// Read their environment as they load.
const mobile = await import("../../../apps/desktop/e2e/mobile");
const { launchReadAware, raBinary, REPO_ROOT, run } = await import("../../../apps/desktop/e2e/readaware");
const { bookPage, escapeRegExp } = await import("../../../apps/desktop/e2e/ui");
type App = Parameters<typeof bookPage>[0];

/** The window of the pictures about a single feature. */
const WINDOW = { width: 600, height: 640 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

const fileOf = (book: string) =>
  book.startsWith("shelf:") ? shelf(book.slice("shelf:".length)) : makeBooks([book])[book]!;

/** A book's title, as its EPUB says it. */
function titleOf(file: string): string {
  const inside = unzipSync(readFileSync(file));
  const said = Object.entries(inside).find(([name]) => name.endsWith(".opf"))!;
  return /<dc:title[^>]*>([^<]+)/.exec(strFromU8(said[1]))![1]!.replace(/&amp;/g, "&").trim();
}

/** What the app calls in `language` what it calls `english` in English: every wording it has for that. */
function says(language: string, english: string): RegExp {
  const flat = (value: object, path = ""): [string, string][] =>
    Object.entries(value).flatMap(([key, text]) =>
      typeof text === "string" ? [[`${path}${key}`, text] as [string, string]] : flat(text, `${path}${key}.`),
    );
  const catalogs = join(REPO_ROOT, "apps/web/src/i18n/locales");
  const read = (locale: string, file: string) =>
    flat(JSON.parse(readFileSync(join(catalogs, locale, file), "utf8")) as object);
  const found = readdirSync(join(catalogs, "en")).flatMap((file) => {
    const there = new Map(read(SCENES[language]!.app, file));
    return read("en", file).flatMap(([key, text]) => (text === english && there.has(key) ? [there.get(key)!] : []));
  });
  if (found.length === 0) throw new Error(`The app never says “${english}”`);
  return new RegExp(`^(?:${[...new Set(found)].map(escapeRegExp).join("|")})$`);
}

const settingsFor = (language: string, theme: string, page?: Page) => ({
  "read-aware-general-settings": {
    language: SCENES[language]!.app,
    readingNotifications: false,
    receiveReminders: false,
  },
  "read-aware-app-settings": { theme },
  ...(page && {
    "read-aware-reader-settings": {
      ...{ theme: "auto", fontFamily: page.font, readingMode: "paginated-single", typographyMode: "custom" },
      customTypography: {
        ...{ fontSizePx: page.size, lineHeight: page.line ?? 1.6, paragraphSpacingEm: 0.5 },
        ...{ pageMarginPercent: page.margin ?? 8, textIndentEm: page.indent ?? null },
      },
    },
  }),
});

/** Opens the only book on the shelf at the place the page asks for. */
async function open(app: App, page: Page): Promise<void> {
  // Around the title a cover says more: its format, or that it is a cover.
  const cover = new RegExp(escapeRegExp(titleOf(fileOf(page.book))), "i");
  await app.getByRole("button", { name: cover }).first().click();
  await bookPage(app).locator("body > *").first().waitFor({ state: "attached", timeout: 20_000 });
  if (page.at) {
    await app.locator("foliate-view").evaluate(async (view, label) => {
      interface Entry {
        label: string;
        href: string;
        subitems?: Entry[];
      }
      const flat = (entries: Entry[]): Entry[] => entries.flatMap((entry) => [entry, ...flat(entry.subitems ?? [])]);
      const reader = view as unknown as { book: { toc: Entry[] }; goTo(href: string): Promise<void> };
      const entry = flat(reader.book.toc).find((candidate) => candidate.label.trim() === label);
      if (!entry) throw new Error(`No ${label} in the contents`);
      await reader.goTo(entry.href);
    }, page.at);
  }
  // A curated font is downloaded the first time, and the text set again.
  if (page.font.startsWith("curated:"))
    for (let waited = 0; ; waited++) {
      const loaded = await bookPage(app)
        .locator("body")
        .evaluate((body) => [...body.ownerDocument.fonts].some((face) => face.status === "loaded"));
      if (loaded) break;
      if (waited === 60) throw new Error(`${page.font} did not load`);
      await Bun.sleep(1000);
    }
  await Bun.sleep(5000);
}

const place = (language: string, name: string, theme: Theme) => {
  mkdirSync(work("raw", language), { recursive: true });
  return work("raw", language, `${name}-${theme}.png`);
};

/** On an iPad, or on the iPhone when READAWARE_E2E_IOS_DEVICE names none. */
async function onApple(language: string, name: string, page: Page, take?: (app: App) => Promise<void>): Promise<void> {
  const app = await mobile.launchReadAwareOnIos({
    ...{
      library: [fileOf(page.book)],
      settings: settingsFor(language, "system", page),
      locale: SCENES[language]!.system,
    },
  });
  const { udid } = await mobile.testSimulator();
  try {
    await mobile.steadyStatusBar("ios");
    await $`xcrun simctl ui ${udid} appearance light`.quiet();
    await open(app, page);
    await take?.(app);
    for (const theme of THEMES) {
      await $`xcrun simctl ui ${udid} appearance ${theme}`.quiet();
      await Bun.sleep(1500);
      await $`xcrun simctl io ${udid} screenshot ${place(language, name, theme)}`.quiet();
    }
  } finally {
    await $`xcrun simctl ui ${udid} appearance light`.quiet();
    await app.close();
  }
}

async function onAndroid(language: string, name: string, page: Page): Promise<void> {
  const app = await mobile.launchReadAwareOnAndroid({
    ...{ library: [fileOf(page.book)], settings: settingsFor(language, "system", page) },
  });
  const emulator = await mobile.testEmulator();
  try {
    await mobile.steadyStatusBar("android");
    await emulator.shell("cmd", "uimode", "night", "no");
    await open(app, page);
    for (const theme of THEMES) {
      await emulator.shell("cmd", "uimode", "night", theme === "dark" ? "yes" : "no");
      await Bun.sleep(2500);
      await app.screenshot({ path: place(language, name, theme) });
    }
  } finally {
    await emulator.shell("cmd", "uimode", "night", "no");
    await app.close();
  }
}

/** The shelf's books: a cover, and a page that says what it is. */
async function shelfBooks(language: string): Promise<string[]> {
  const covers = await drawCovers(language);
  mkdirSync(work("books", language), { recursive: true });
  return SHELVES[language]!.map(([title, author], index) => {
    const file = work("books", language, `${String(index + 1).padStart(2, "0")}.epub`);
    const book = { title, author, language: SCENES[language]!.app, cover: "cover.jpg" };
    const images = { "cover.jpg": new Uint8Array(readFileSync(covers[index]!)) };
    writeFileSync(file, epub({ ...book, images, chapters: [{ title, body: `<h1>${title}</h1><p>${author}</p>` }] }));
    return file;
  });
}

/** An isolated app on this Mac in each theme, for `take` to bring to its picture. */
async function onDesktop(
  ...[language, name, books, viewport, take, page]: [
    ...[language: string, name: string, books: string[], viewport: { width: number; height: number }],
    ...[take?: (app: App) => Promise<void>, page?: Page],
  ]
): Promise<void> {
  for (const theme of THEMES) {
    const data = mkdtempSync(join(tmpdir(), "readaware-picture-"));
    try {
      await run([raBinary(), "--data-dir", data, "init"], REPO_ROOT);
      // The shelf shows what was added last first.
      for (const book of books.toReversed()) await run([raBinary(), "--data-dir", data, "import", book], REPO_ROOT);
      const db = new Database(join(data, "read-aware.db"));
      for (const [key, value] of Object.entries(settingsFor(language, theme, page)))
        db.run("INSERT INTO app_kv (key, value_json, updated_at) VALUES (?1, ?2, ?3)", [
          ...[key, JSON.stringify(value), new Date().toISOString()],
        ]);
      db.close();
      const app = await launchReadAware({ data, viewport, locale: SCENES[language]!.system, errors: "any" });
      try {
        await take?.(app);
        await Bun.sleep(2500);
        await app.screenshot({ path: place(language, name, theme) });
      } finally {
        await app.close();
      }
    } finally {
      rmSync(data, { recursive: true, force: true });
    }
  }
}

/** Shows the reader's controls, which a key press toggles. */
async function controls(app: App, language: string): Promise<void> {
  const back = app.getByRole("button", { name: says(language, "Back to shelf") });
  for (let attempt = 0; attempt < 5 && !(await back.isVisible()); attempt++) {
    await app.keyboard.press(" ");
    await Bun.sleep(1200);
  }
}

/** What a plugin calls something in `language`. */
function inLanguage(text: PluginLocalizedText, language: string): string {
  return typeof text === "string" ? text : (text.translations?.[SCENES[language]!.app] ?? text.default);
}

/** One sentence in focus: the first the page has, the others dimmed. */
async function oneSentence(app: App, language: string, page: Page): Promise<void> {
  await open(app, page);
  await controls(app, language);
  await app.getByRole("button", { name: inLanguage(sentenceReaderCopy.enable, language), exact: true }).click();
  await Bun.sleep(1500);
  // A title is a sentence too, and the book's own words come after it.
  for (let step = 0; step < (page.skip ?? 1); step++) {
    await app.keyboard.press("ArrowDown");
    await Bun.sleep(900);
  }
  // The controls leave when the pointer does.
  await Bun.sleep(4000);
}

/** The same sentence highlighted on whatever the app runs on. */
async function highlighted(app: App, { paragraph, sentence }: Scenes["sync"]): Promise<void> {
  await bookPage(app).getByText(paragraph).first().selectText({ text: sentence, timeout: 8000 });
  await Bun.sleep(700);
  await app.keyboard.press("h");
  await Bun.sleep(1500);
}

/** The key of the model that answers for real; the profile that holds it is removed. */
const modelKey = () => {
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key) throw new Error("The agent's answers are a real model's: set DEEPSEEK_API_KEY");
  return key;
};

async function connect(app: App, language: string): Promise<void> {
  const called = (english: string) => ({ name: says(language, english) });
  await app.keyboard.press("ControlOrMeta+,");
  // In a window this narrow a section's name takes the place of the dialog's.
  const settings = app.getByRole("dialog");
  await settings.getByRole("button", called("AI")).first().click();
  await settings.getByRole("combobox", called("AI Provider")).click();
  await app
    .getByRole("option", { name: /DeepSeek/ })
    .first()
    .click();
  await settings.getByRole("textbox", called("API Key")).fill(modelKey());
  await settings
    .getByRole("button", { name: new RegExp(says(language, "Primary model").source.replace(/\$$/, "")) })
    .click();
  await app.getByRole("option", { name: /flash/i }).first().click();
  // Web search has a test of its own further down, which some languages call the same.
  await settings.getByRole("button", called("Test Connection")).first().click();
  await settings.getByRole("status").filter({ hasText: /ok/i }).waitFor({ timeout: 40_000 });
  await settings.getByRole("button", called("Close settings")).click();
}

/** Asks about the shelf and waits until the answer has stopped growing. */
async function ask(app: App, language: string): Promise<string> {
  await app.getByRole("textbox", { name: says(language, "Message") }).fill(SCENES[language]!.question);
  await app.keyboard.press("Enter");
  const page = app.getByRole("main");
  const answered = page.getByRole("button", { name: says(language, "Copy message") });
  await answered.nth(1).waitFor({ timeout: 90_000 });
  let said = await page.innerText();
  for (let still = 0; still < 4; ) {
    await Bun.sleep(1000);
    const now = await page.innerText();
    still = now === said ? still + 1 : 0;
    said = now;
  }
  return said;
}

/** The librarian's real answer about this language's shelf. */
async function answer(language: string): Promise<void> {
  const data = mkdtempSync(join(tmpdir(), "readaware-picture-"));
  let profile: { root: string; dataDir: string } | undefined;
  const start = (resume?: string) =>
    launchReadAware({
      ...{
        data: resume ? undefined : data,
        resume,
        keepProfile: true,
        viewport: WINDOW,
        locale: SCENES[language]!.system,
      },
      ...{ errors: "any", onProfile: (made) => (profile = made) },
    });
  const set = (directory: string, theme: Theme) => {
    const db = new Database(join(directory, "read-aware.db"));
    for (const [key, value] of Object.entries(settingsFor(language, theme)))
      db.run("INSERT OR REPLACE INTO app_kv (key, value_json, updated_at) VALUES (?1, ?2, ?3)", [
        ...[key, JSON.stringify(value), new Date().toISOString()],
      ]);
    db.close();
  };
  const shot = async (app: App, theme: Theme) => {
    await app.getByRole("main").evaluate((main) => {
      for (const element of main.querySelectorAll("*")) element.scrollTop = 0;
    });
    await Bun.sleep(2500);
    await app.screenshot({ path: place(language, "agent", theme) });
  };
  try {
    await run([raBinary(), "--data-dir", data, "init"], REPO_ROOT);
    for (const book of (await shelfBooks(language)).toReversed())
      await run([raBinary(), "--data-dir", data, "import", book], REPO_ROOT);
    set(data, "light");
    const light = await start();
    try {
      await connect(light, language);
      await light
        .getByRole("button", { name: says(language, "Agent") })
        .first()
        .click();
      console.log(language, await ask(light, language));
      await shot(light, "light");
    } finally {
      await light.close();
    }
    set(profile!.dataDir, "dark");
    const dark = await start(profile!.root);
    try {
      await dark
        .getByRole("button", { name: says(language, "Agent") })
        .first()
        .click();
      await Bun.sleep(2000);
      await shot(dark, "dark");
    } finally {
      await dark.close();
    }
  } finally {
    rmSync(data, { recursive: true, force: true });
    if (profile) rmSync(profile.root, { recursive: true, force: true });
  }
}

const SCREENS: Record<string, (language: string) => Promise<void>> = {
  shelf: async (language) => onDesktop(language, "shelf", await shelfBooks(language), { width: 1060, height: 770 }),
  tablet: (language) => onApple(language, "tablet", SCENES[language]!.tablet),
  phone: (language) => onAndroid(language, "phone", SCENES[language]!.phone),
  reader: (language) => {
    const { reader } = SCENES[language]!;
    const take = (app: App) => oneSentence(app, language, reader);
    return onDesktop(language, "reader", [fileOf(reader.book)], WINDOW, take, reader);
  },
  "sync-tablet": (language) => {
    const { sync } = SCENES[language]!;
    return onApple(language, "sync-tablet", sync.page, (app) => highlighted(app, sync));
  },
  "sync-phone": (language) => {
    const { sync } = SCENES[language]!;
    return onApple(language, "sync-phone", { ...sync.page, ...sync.phone }, (app) => highlighted(app, sync));
  },
  agent: answer,
  plugins: (language) =>
    onDesktop(language, "plugins", [], WINDOW, async (app) => {
      await Bun.sleep(1500);
      await app.keyboard.press("ControlOrMeta+,");
      const settings = app.getByRole("dialog");
      await settings
        .getByRole("button", { name: says(language, "Plugins") })
        .first()
        .click();
      await Bun.sleep(1500);
    }),
};

const failed: string[] = [];
for (const language of languages) {
  try {
    await SCREENS[screen]!(language);
    console.log(language, screen, "done");
  } catch (error) {
    failed.push(language);
    console.error(language, screen, error);
  }
}
process.exit(failed.length > 0 ? 1 : 0);
