/**
 * Every page of the app on a phone, looked over for what makes a screen
 * careless (layout.ts): words over each other, broken in two, cut off or
 * pushed out of their button, edges that nearly line up. In several languages,
 * because most of it only shows where the words are longer than the English
 * ones the page was drawn with. Runs as the iOS and the Android build
 * (ios/layout.e2e.ts, android/layout.e2e.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect as assert } from "bun:test";
import { type DeviceApp, expect, type Locator, test } from "@ahpx/understudy";
import { LANGUAGES, type Language, type Say, speaking } from "./languages";
import { type LayoutFault, layoutFaults } from "./layout";
import type { MobileLaunchOptions } from "./mobile";
import { type Look, lookName, looksOr, picture } from "./pictures";
import { rest, scrollTo } from "./screens";
import { expectFingerSizedControls } from "./touch-targets";
import { bookPage, BOOKS, DILEMMA, PHONE_PLUGINS, selectPassage } from "./ui";

/** What the books and the reader bring: their words may be cut short, the app's may not. */
const CONTENT = [
  "Refactoring",
  "卡拉马佐夫兄弟",
  "陀思妥耶夫斯基",
  "如何用提问解决问题",
  "Chapter 3",
  "Addison-Wesley",
  "译文出版社",
  "dilemma",
  "explain",
  "instance",
];
const SECTIONS = ["General", "Reading", "AI", "Plugins", "Appearance", "Customize", "Account", "Data & Sync", "About"];
/** What leads to the pages one level down, by the section it is in. */
const SUBPAGES = {
  AI: ["Saved questions", "Web search"],
  Customize: [
    ...["Primary navigation", "Shelf header", "Agent message field"],
    ...["Reader toolbar", "Selection menu", "Chat message field", "Reader header & footer"],
  ],
  About: ["More diagnostics"],
};
/** The word each look marks, one of its own: a second mark on a word is an edit of the first. */
const MARKED = ["dilemma", "explain", "instance"];
/** How long a book is read before it is left, so that the statistics have something to say. */
const READING_MS = 7_000;
const NOTE = "A note long enough to run over to a second line on a phone.";
const CONVERSATIONS = ["What Ivan believes", "Books by Martin Fowler"];

export interface LayoutPhone {
  name: string;
  launch: (options?: MobileLaunchOptions) => Promise<DeviceApp>;
  /** Each looks over every page, so they are the ones whose words are the longest or break differently. */
  languages: readonly Language[];
  /**
   * Touches the screen at a point in the page's CSS pixels, where a page has
   * the focus only once it was touched: reading time counts from then on.
   */
  tap?: (point: { x: number; y: number; scale: number }) => Promise<void>;
}

export function phoneLayoutSuite({ name: platform, launch, languages, tap }: LayoutPhone): void {
  describe(`the pages on ${platform}`, () => {
    let app: DeviceApp;
    let say: Say = speaking("en");
    /** Light in every language, unless a run that takes pictures asks for others. */
    const looks = looksOr(languages.map((language) => ({ language, theme: "light" })));
    let wearing: Look = { language: "en", theme: "light" };
    /** What the screens of one test showed. */
    let faults: string[] = [];

    beforeAll(async () => {
      app = await launch({
        library: [BOOKS.refactoring.file, BOOKS.karamazov.file, BOOKS.berger.file],
        conversations: CONVERSATIONS,
      });
      if (!tap) return;
      const { width, height, scale } = await app.evaluate(() => ({
        width: innerWidth,
        height: innerHeight,
        scale: devicePixelRatio,
      }));
      // The empty shelf under the one row of books.
      await tap({ x: width / 2, y: height * 0.7, scale });
      await expect(async () => assert(await app.evaluate(() => document.hasFocus())).toBe(true)).toPass();
    });
    afterAll(() => app?.close());

    const button = (name: string, how?: "starts", within: DeviceApp | Locator = app) =>
      within.getByRole("button", { name: say(name, how) }).first();

    /** A book's cover: its title is not first in every language. */
    const cover = (title: string | RegExp) =>
      app
        .getByRole("button", { name: typeof title === "string" ? title : new RegExp(title.source.replace("^", "")) })
        .first();

    /** Looks over the screen as it stands. A fault counts if it is still there once the screen has settled. */
    const look = async (screen: string) => {
      await rest(app);
      await picture(app, platform.replace(/^the /, ""), wearing, screen);
      let seen: LayoutFault[] = [];
      for (let look = 0; look < 3; look++) {
        seen = await layoutFaults(app, CONTENT);
        if (seen.length === 0) break;
        await Bun.sleep(400);
      }
      faults.push(
        ...seen.map(({ rule, text, detail, at }) => `${screen}: ${rule} “${text}” ${detail} at ${at.join(", ")}`),
      );
    };
    /** Looks over a page or a dialog from its top to its end, a screenful at a time. */
    const lookThrough = async (screen: string) => {
      for (let step = 0; step < 12 && (await scrollTo(app, step)); step++) await look(`${screen} (${step + 1})`);
    };
    /** Says what the screens looked over so far showed, all of it at once. */
    const report = () => {
      const all = faults;
      faults = [];
      assert(all).toEqual([]);
    };

    /** Back to the shelf from wherever a test stopped, so that one failure is one. */
    const home = async () => {
      faults = [];
      const navigation = app.getByRole("navigation", { name: say("Primary navigation") });
      await expect(async () => {
        if ((await app.getByRole("dialog").count()) > 0) await app.keyboard.press("Escape");
        else if (await button("Done").isVisible()) await button("Done").click();
        else if ((await navigation.count()) === 0) {
          await readerControls();
          await button("Back to shelf").click();
        }
        await expect(app.getByRole("dialog")).toHaveCount(0, { timeout: 700 });
        await expect(navigation).toBeVisible({ timeout: 700 });
        await page("Library");
        // The reader stays a moment on its way out, with a More of its own.
        await expect(button("Back to shelf")).toHaveCount(0, { timeout: 700 });
      }).toPass({ timeout: 20_000 });
    };
    const closeAll = async () => {
      await expect(async () => {
        if ((await app.getByRole("dialog").count()) > 0) await app.keyboard.press("Escape");
        await expect(app.getByRole("dialog")).toHaveCount(0, { timeout: 700 });
      }).toPass();
    };
    const page = async (name: "Library" | "Agent" | "Notes") => {
      const entry = app.getByRole("navigation", { name: say("Primary navigation") }).getByRole("button", {
        name: say(name),
      });
      await entry.click();
      await expect(entry).toHaveAttribute("aria-current", "page");
    };
    const fromMore = async (name: string) => {
      await button("More").click();
      await button(name).click();
    };
    const settings = async (section: string): Promise<Locator> => {
      await fromMore("Settings");
      const dialog = app.getByRole("dialog").filter({ has: button("Close settings") });
      const sections = dialog.getByRole("navigation", { name: say("Settings sections") });
      await sections
        .getByRole("button", { name: say(section, "starts") })
        .first()
        .click();
      await expect(sections).toHaveCount(0);
      return dialog;
    };
    const readerControls = async () => {
      await expect(async () => {
        if (await button("Back to shelf").isVisible()) return;
        await app.keyboard.press(" ");
        await expect(button("Back to shelf")).toBeVisible({ timeout: 2_000 });
      }).toPass();
    };
    /** Opens one of the reader's sheets and looks it over. */
    const sheet = async (name: string) => {
      await readerControls();
      await button(name).click();
      await lookThrough(`the reader's ${name}`);
    };

    test("the look over a screen sees what it is for", async () => {
      const bad = await app.evaluate(() => {
        const samples = document.createElement("div");
        samples.id = "layout-samples";
        samples.setAttribute("role", "dialog");
        samples.style.cssText =
          "position:fixed;inset:0;z-index:999;background:#fff;color:#000;font:14px/20px sans-serif;padding:60px 24px";
        samples.innerHTML = `
          <p>One line of the page</p><p>Another line of the page</p><p>And a third line of it</p>
          <p style="margin-left:7px">Nearly on the edge</p>
          <button aria-label="Copy" style="display:block;border:0;background:none;margin-left:6px;padding:0;width:16px;height:16px"><svg width="16" height="16"><rect width="16" height="16"/></svg></button>
          <svg width="80" height="16" style="overflow:hidden"><text x="0" y="12" text-anchor="middle">12 AM</text></svg>
          <div style="position:relative;height:24px"><span style="position:absolute">January</span><span style="position:absolute;left:30px">March</span></div>
          <div style="position:relative;height:24px"><span style="position:absolute">《二月》</span><span style="position:absolute;left:50px">。</span></div>
          <div style="position:relative;height:24px"><span style="position:absolute">《三月》</span><span style="position:absolute;left:42px">。</span></div>
          <p style="width:52px;overflow-wrap:anywhere">Inhaltsverzeichnis</p>
          <button style="width:90px;height:28px;border:1px solid">Choose where to save it</button>
          <p style="width:120px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">A label cut short by its row</p>
          <p style="width:200px;font-size:12px;line-height:13px">A longer explanation whose two lines nearly touch each other</p>
          <div style="display:flex;flex-wrap:wrap;gap:8px"><span>First</span><span style="flex-basis:95%">second</span></div>
          <span style="display:inline-block;border:1px solid;padding:0 1px">In a tight box</span>`;
        document.body.append(samples);
        return samples.id;
      });
      try {
        const faults = await layoutFaults(app);
        const seen = new Set(faults.map(({ rule }) => rule));
        const expected: LayoutFault["rule"][] = [
          "near-edge",
          "overlap",
          "broken-word",
          "spilled",
          "cut",
          "clipped",
          "leading",
          "needless-wrap",
          "touches-border",
        ];
        assert(expected.filter((rule) => !seen.has(rule))).toEqual([]);
        // The empty halves of two Chinese marks may share room, the marks themselves may not.
        assert(
          faults.filter(({ rule, text }) => rule === "overlap" && text.includes("月")).map(({ text }) => text),
        ).toEqual(["《三月》 | 。"]);
        assert(faults.filter(({ rule }) => rule === "near-edge").map(({ text }) => text)).toEqual([
          "Nearly on the edge",
          "Copy",
        ]);
      } finally {
        await app.evaluate((id: string) => document.getElementById(id)?.remove(), bad);
      }
    });

    describe.each(looks.map((worn) => [lookName(worn), worn] as const))("in %s", (_, worn) => {
      const { language, theme } = worn;
      beforeAll(async () => {
        await home();
        const general = await settings("General");
        await general.getByRole("combobox", { name: say("Language") }).click();
        await app.getByRole("option", { name: LANGUAGES[language], exact: true }).click();
        say = speaking(language);
        await expect(button("Close settings")).toBeVisible();
        await closeAll();
        if (theme !== wearing.theme) {
          const choice = button(theme === "dark" ? "Dark" : "Light", undefined, await settings("Appearance"));
          await choice.click();
          await expect(choice).toHaveAttribute("aria-pressed", "true");
          await closeAll();
        }
        wearing = worn;
      });

      beforeEach(home);

      test("the shelf, its menus and its dialogs", async () => {
        await look("the shelf");
        await button("More").click();
        await look("the More menu");
        await button("Shelf view", "starts").click();
        await look("the shelf's view");
        await button("List").click();
        await app.keyboard.press("Escape");
        await app.keyboard.press("Escape");
        await expect(button("List")).toHaveCount(0);
        await look("the shelf as a list");
        await expectFingerSizedControls(app, "the shelf as a list");
        await button("More").click();
        await button("Shelf view", "starts").click();
        await button("Grid").click();
        await app.keyboard.press("Escape");
        await app.keyboard.press("Escape");
        await expect(button("Grid")).toHaveCount(0);

        await fromMore("Select books");
        await cover(BOOKS.berger.title).click();
        await look("the bar of a selection");
        await button("Edit selected books").click();
        const tags = app.getByRole("combobox", { name: say("Add tags") });
        for (const tag of ["Questions", "Business", "To reread"]) {
          await tags.fill(tag);
          await tags.press("Enter");
        }
        await lookThrough("the edit of several books");
        await expectFingerSizedControls(app, "the edit of several books");
        await closeAll();
        await button("Add selected to collection").click();
        await expect(app.getByRole("textbox", { name: say("New collection") })).toBeVisible();
        await look("the choice of a collection");
        await closeAll();
        await button("Done").click();

        await cover(BOOKS.karamazov.title).click({ button: "right" });
        await look("a book's menu");
        await app.getByRole("menuitem", { name: say("Book info") }).click();
        await lookThrough("a book's details");
        await expectFingerSizedControls(app, "a book's details");
        await button("Edit").click();
        await lookThrough("the edit of a book");
        await closeAll();
        await button("Search").click();
        await look("the search");
        await closeAll();
        report();
      });

      test("the Agent, the notes and the statistics", async () => {
        await page("Agent");
        await look("the Agent page");
        await app.getByRole("heading", { level: 1 }).getByRole("button").click();
        await look("the conversations");
        await app.getByRole("option", { name: CONVERSATIONS[0] }).click();
        await look("a conversation");
        await page("Notes");
        await look("the notes");
        await fromMore("Import notes");
        await look("the import of notes");
        await closeAll();
        await page("Library");
        await fromMore("Stats");
        await lookThrough("the stats");
        await page("Library");
        report();
      });

      for (const section of SECTIONS)
        test(`the settings: ${section}`, async () => {
          await settings(section);
          await lookThrough(section);
          await closeAll();
          report();
        });

      test("the settings' further pages and dialogs", async () => {
        for (const plugin of PHONE_PLUGINS) {
          const plugins = await settings("Plugins");
          await plugins
            .getByRole("button", { name: say(plugin, "starts") })
            .first()
            .click();
          await expect(plugins.getByRole("heading", { name: say(plugin), level: 1 })).toBeAttached();
          await lookThrough(`the page of ${plugin}`);
          await closeAll();
        }
        for (const [section, ways] of Object.entries(SUBPAGES))
          for (const way of ways) {
            await button(way, undefined, await settings(section)).click();
            await lookThrough(`${section}, ${way}`);
            await closeAll();
          }
        const ai = await settings("AI");
        await ai.getByRole("combobox", { name: say("AI Provider") }).click();
        await look("the AI providers");
        await app.keyboard.press("Escape");
        await closeAll();
        await button("Connect account", undefined, await settings("Account")).click();
        await look("the connection of an account");
        await closeAll();
        await button("Export", undefined, await settings("Data & Sync")).click();
        await expect(app.getByRole("dialog", { name: say("Export a backup") })).toBeVisible();
        await look("the export of a backup");
        await closeAll();
        report();
      });

      test("the reader and what opens over the page", async () => {
        await cover(BOOKS.refactoring.title).click();
        await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 20_000 });
        await readerControls();
        await look("the reader's controls");
        await sheet("Table of contents");
        const chapter = app
          .getByRole("dialog")
          .getByRole("button", { name: "Chapter 3 Bad Smells in Code", exact: true });
        await chapter.click();
        await expect(bookPage(app).getByRole("heading", { name: /^Chapter 3\s*Bad Smells in Code$/ })).toBeInViewport();
        await sheet("Reading appearance");
        await expectFingerSizedControls(app, "the reader's appearance");
        const tab = (name: string) => app.getByRole("tab", { name: say(name) });
        for (const name of ["Layout", "Page"]) {
          await tab(name).click();
          await lookThrough(`the reader's appearance, ${name}`);
          await expectFingerSizedControls(app, `the reader's appearance, ${name}`);
        }
        for (const [name, page] of [
          [
            "Text",
            app
              .getByRole("button")
              .filter({ hasText: new RegExp(say("Change font").source.replace("^", "")) })
              .first(),
          ],
          ["Layout", button("Advanced typography")],
        ] as const) {
          await tab(name).click();
          await page.click();
          await lookThrough(`the reader's appearance, a page of ${name}`);
          // The way back in its head, before the toolbar's button of the same name.
          await button("Reading appearance").click();
        }
        await app.keyboard.press("Escape");
        await expect(tab("Text")).toHaveCount(0);
        await selectPassage(app, DILEMMA, MARKED[looks.indexOf(worn)]!);
        await look("the menu of a selection");
        await button("Add a note").click();
        const note = app.getByRole("textbox", { name: say("Your note") });
        await note.fill(NOTE);
        await look("the note's editor");
        await note.press("ControlOrMeta+Enter");
        await expect(note).toHaveCount(0);
        await sheet("Notes");
        await closeAll();
        // A plugin's panel: a sheet too, opened from More.
        await readerControls();
        await button("More").click();
        await button("Words").click();
        await expect(app.getByRole("dialog", { name: say("Words") })).toBeVisible();
        await look("a plugin's panel over the book");
        await closeAll();
        // Where a plugin's content stands on the page is chosen from More too.
        await readerControls();
        await button("More").click();
        await button("Translation").click();
        await expect(app.getByRole("dialog", { name: say("Translation") })).toBeVisible();
        await look("the choice of a translation on the page");
        await closeAll();
        await sheet("Chat");
        await button("Back to the book").click();
        await readerControls();
        await button("Search this book").click();
        await app.keyboard.type("dilemma");
        await expect(app.getByRole("button", { name: /dilemma/ }).first()).toBeVisible({ timeout: 20_000 });
        await look("the search of a book");
        await closeAll();
        report();
      });

      test("the end of a book, and what reading leaves behind", async () => {
        await cover(BOOKS.refactoring.title).click();
        await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 20_000 });
        // The stats count reading from a few seconds on.
        await Bun.sleep(READING_MS);
        await readerControls();
        await app.getByRole("slider", { name: say("Reading position") }).press("End");
        await button("Stay here").click();
        const end = app.getByRole("region", { name: say("The end of {{title}}") });
        await expect(async () => {
          await app.keyboard.press("ArrowRight");
          await expect(end).toBeVisible({ timeout: 1_500 });
        }).toPass({ timeout: 30_000 });
        await look("the end of the book");
        await app.keyboard.press("ArrowLeft");
        await expect(end).toHaveCount(0);
        await readerControls();
        await button("Back to shelf").click();
        await expect(app.getByRole("navigation", { name: say("Primary navigation") })).toBeVisible();
        await page("Notes");
        await lookThrough("the notes of a book");
        await page("Library");
        await fromMore("Stats");
        await lookThrough("the stats of a year");
        // Its one book is named on the one day of this month.
        const periods = app.getByRole("navigation", { name: say("Year and months") });
        await periods.getByRole("button").nth(1).click();
        await expect(app.getByRole("link", { name: /Refactoring/ })).toBeVisible();
        await lookThrough("the stats of a month");
        await button("Chart").click();
        await lookThrough("the stats of a month, with its chart");
        // The page stands as it was left, in the next language too.
        await button("Hide chart").click();
        await periods.getByRole("button", { name: say("Whole year") }).click();
        await page("Library");
        report();
      });
    });
  });
}
