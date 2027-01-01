/**
 * What the built-in plugins draw, with something in it: their own pages, the
 * dialogs they open, what they add to a book and what they say in the app's
 * own places. shots/desktop.e2e.ts has
 * their pages in the settings as a new installation shows them.
 */
import { afterAll, beforeAll, beforeEach, describe } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { ACROSS_BOOKS, BOOK_SETS, inLocale } from "../../../../plugins/question-sets/src/sets";
import { answerBackgroundWork, connectModel, systemStarts } from "../ai";
import { calibreLibrary } from "../calibre-library";
import { FakeModel } from "../fake-model";
import { FakeWeb, rssFeed } from "../fake-web";
import { png, writePng } from "../images";
import { LANGUAGES, type Say, speaking } from "../languages";
import { type Look, lookName, looksOr, picture } from "../pictures";
import { launchReadAware, raBinary, REPO_ROOT, run } from "../readaware";
import { rest, scrollTo } from "../screens";
import { commitHistory } from "../seams";
import { dayAgo, read as sitting } from "../stats-page";
import { bookPage, BOOKS, DILEMMA, installRepoPlugin, selectPassage } from "../ui";

const LEXICOGRAPHER = "You are a meticulous lexicographer embedded in a reading app.";
const GIST = "Here: knowing how to refactor is one thing, deciding when to start and stop is the hard part.";
const DEFINITION = "A situation in which a difficult choice has to be made between two or more alternatives.";
/** In the line format the dictionary asks its model for. */
const ENTRY = [
  `GIST: ${GIST}`,
  "HEADWORD: dilemma",
  "PRONUNCIATION: /dɪˈlɛmə/",
  `SENSE: noun | ${DEFINITION}`,
  "EXAMPLE: He faced the dilemma of telling her or keeping quiet.",
  "SENSE: noun | An argument forcing an opponent to choose between two unfavourable ends.",
  "ETYMOLOGY: Late Latin, from Greek dilēmma, di- “twice” and lēmma “premise”.",
].join("\n");

/** The repository's plugins that say something in the app's own places and do not come with it. */
const FROM_THE_MARKETPLACE = [
  ["reading-goals", "Daily Goal"],
  ["reading-time", "Reading Time"],
  ["shelf-groups", "More Groupings"],
  ["question-sets", "Question Ideas"],
] as const;

const TRANSLATOR = "You are a literary translator embedded in a reading app.";
/** By sentence of the passage: a translation in no language in particular would say nothing. */
const TRANSLATION = [
  "难题来了。",
  "怎样删掉一个实例变量，怎样建立一个层次结构，这很容易讲清楚。",
  "这些都是简单的事。",
  "可要说清楚什么时候该这么做，就没有现成的答案了。",
  "我不想诉诸某种含糊的编程美学（坦白说，我们顾问常常这么干），我想要更扎实一点的东西。",
];

const looks = looksOr([{ language: "en", theme: "light" }]);

describe.each(looks.map((worn) => [lookName(worn), worn] as const))("the plugins in %s", (_, worn: Look) => {
  let app: LaunchedApp;
  let say: Say = speaking("en");
  const files = mkdtempSync(join(tmpdir(), "readaware-shots-plugins-"));
  const model = FakeModel.start();
  const web = FakeWeb.start();
  const button = (name: string, how?: "starts", within: App | Locator = app) =>
    within.getByRole("button", { name: say(name, how) }).first();
  const look = async (screen: string) => {
    await rest(app);
    // A receipt lies over the page it is about.
    await expect(app.getByRole("status").filter({ has: app.getByRole("button") })).toHaveCount(0, { timeout: 12_000 });
    await picture(app, "desktop", worn, `plugin: ${screen}`);
  };
  const lookThrough = async (screen: string) => {
    for (let step = 0; step < 12 && (await scrollTo(app, step)); step++) await look(`${screen} (${step + 1})`);
  };
  const closeAll = async () => {
    await expect(async () => {
      if ((await app.getByRole("dialog").count()) > 0) await app.keyboard.press("Escape");
      await expect(app.getByRole("dialog")).toHaveCount(0, { timeout: 700 });
    }).toPass();
  };
  const navigation = () => app.getByRole("navigation", { name: say("Primary navigation") });
  const settings = async (section: string): Promise<Locator> => {
    await app.keyboard.press("ControlOrMeta+,");
    const dialog = app.getByRole("dialog").filter({ has: button("Close settings") });
    const entry = dialog
      .getByRole("navigation", { name: say("Settings sections") })
      .getByRole("button", { name: say(section) });
    await entry.click();
    await expect(entry).toHaveAttribute("aria-current", "page");
    return dialog;
  };
  const pluginPage = async (plugin: string): Promise<Locator> => {
    const plugins = await settings("Plugins");
    await button(plugin, "starts", plugins).click();
    await expect(plugins.getByRole("heading", { name: say(plugin), level: 1 })).toBeAttached();
    return plugins;
  };
  /** Runs a command of the palette: what a plugin puts there opens in a dialog. */
  const command = async (name: string) => {
    await app.keyboard.press("ControlOrMeta+K");
    const palette = app.getByRole("dialog");
    await expect(palette.getByRole("combobox")).toBeVisible();
    await palette
      .getByRole("option", { name: say(name, "starts") })
      .first()
      .click();
  };
  /** A book's cover: its title is not first in every language. */
  const cover = (title: string) => app.getByRole("button", { name: title }).first();
  const readerControls = async () => {
    await expect(async () => {
      if (await button("Back to shelf").isVisible()) return;
      await app.keyboard.press(" ");
      await expect(button("Back to shelf")).toBeVisible({ timeout: 2_000 });
    }).toPass();
  };
  const read = async () => {
    await cover(BOOKS.refactoring.title).click();
    await expect(navigation()).toHaveCount(0, { timeout: 20_000 });
    await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 20_000 });
    await readerControls();
    // The book opens where the test before left it, which is this chapter from the second time on.
    const chapter = bookPage(app).getByRole("heading", { name: /^Chapter 3\s*Bad Smells in Code$/ });
    if (await chapter.isVisible()) return;
    await button("Table of contents").click();
    await app.getByRole("button", { name: "Chapter 3 Bad Smells in Code", exact: true }).click();
    await expect(chapter).toBeInViewport();
  };
  /** Back to the shelf from wherever a test stopped, so that one failure is one. */
  const home = async () => {
    await expect(async () => {
      if ((await app.getByRole("dialog").count()) > 0) await app.keyboard.press("Escape");
      else if ((await navigation().count()) === 0) {
        const exit = button("Exit reading by sentence or paragraph");
        if (await exit.isVisible()) await exit.click();
        await readerControls();
        await button("Back to shelf").click();
      }
      await expect(app.getByRole("dialog")).toHaveCount(0, { timeout: 700 });
      await expect(navigation()).toBeVisible({ timeout: 700 });
      await navigation()
        .getByRole("button", { name: say("Library") })
        .click();
    }).toPass({ timeout: 20_000 });
  };

  beforeAll(async () => {
    answerBackgroundWork(model);
    model.respond(systemStarts(LEXICOGRAPHER), { text: ENTRY });
    model.respond(systemStarts(TRANSLATOR), {
      text: TRANSLATION.map((sentence, index) => `[${index + 1}] ${sentence}`).join("\n"),
    });
    const article = (title: string, day: number) => ({
      title,
      link: `https://example.org/${day}`,
      date: `2026-12-${String(day).padStart(2, "0")}T08:00:00Z`,
      html: `<p>${title}, at length.</p>`,
    });
    web.route(
      "GET /night-shift.xml",
      rssFeed("Night Shift Notes", [
        article("First Light", 14),
        article("Second Wind", 15),
        article("Small Hours", 17),
      ]),
    );
    web.route("GET /slow-reading.xml", rssFeed("The Slow Reading Letter", [article("On rereading", 9)]));
    web.route("GET /search.json", () =>
      Response.json({
        docs: [
          {
            key: "/works/OL1W",
            title: "Refactoring",
            subtitle: "Improving the Design of Existing Code",
            author_name: ["Martin Fowler"],
            first_publish_year: 1999,
            ratings_average: 4.25,
            ratings_count: 120,
            number_of_pages_median: 448,
            subject: ["Software refactoring", "Object-oriented programming"],
            cover_i: 12345,
          },
        ],
      }),
    );
    web.route("GET /works/OL1W.json", () => Response.json({ description: "How to improve code that already works." }));
    web.route(
      "GET /b/id/12345-L.jpg",
      () => new Response(png(200, 300, [180, 90, 40]), { headers: { "content-type": "image/png" } }),
    );
    app = await launchReadAware({
      library: [BOOKS.refactoring.file, BOOKS.karamazov.file, BOOKS.berger.file],
      errors: "any",
    });
    await web.routeOrigins(app, ["https://openlibrary.org", "https://covers.openlibrary.org"]);
    for (const [id, name] of FROM_THE_MARKETPLACE) await installRepoPlugin(app, id, name);
    await connectModel(app, model);
    const general = await settings("General");
    await general.getByRole("combobox", { name: say("Language") }).click();
    await app.getByRole("option", { name: LANGUAGES[worn.language], exact: true }).click();
    say = speaking(worn.language);
    await expect(button("Close settings")).toBeVisible();
    const theme = button(worn.theme === "dark" ? "Dark" : "Light", undefined, await settings("Appearance"));
    await theme.click();
    await expect(theme).toHaveAttribute("aria-pressed", "true");
    await closeAll();
  });
  afterAll(async () => {
    await app?.close();
    await Promise.all([model.stop(), web.stop()]);
    rmSync(files, { recursive: true, force: true });
  });
  beforeEach(home);

  test("RSS Reader", async () => {
    await command("RSS: subscriptions");
    const rss = app.getByRole("dialog");
    await expect(button("Add feed", undefined, rss)).toBeVisible();
    await look("RSS, no feeds");
    for (const feed of ["/night-shift.xml", "/slow-reading.xml"]) {
      await button("Add feed", undefined, rss).click();
      const url = rss.getByRole("textbox", { name: say("Feed URL") });
      if (feed === "/night-shift.xml") await look("RSS, add a feed");
      await url.fill(web.url(feed));
      await button("Subscribe", undefined, rss).click();
      await expect(url).toHaveCount(0, { timeout: 20_000 });
    }
    await look("RSS, the feeds");
    await rss.getByRole("button", { name: /^Night Shift Notes/ }).click();
    await look("RSS, a feed");
    await closeAll();
  });

  test("Dictionary", async () => {
    await command("Dictionary: saved words");
    await look("Dictionary, no words");
    await closeAll();
    await read();
    await selectPassage(app, DILEMMA, "dilemma");
    await button("Look up").click();
    await expect(app.getByRole("dialog").getByText(DEFINITION)).toBeVisible();
    await lookThrough("Dictionary, a word looked up");
    await closeAll();
    await selectPassage(app, DILEMMA, ((await bookPage(app).getByText(DILEMMA).textContent()) ?? "").trim());
    await button("Translate").click();
    const passage = app.getByRole("dialog", { name: say("Translate") });
    await expect(passage.getByText(TRANSLATION[4]!)).toBeVisible();
    await look("Dictionary, a passage translated");
    await passage.getByRole("button", { name: "dilemma", exact: true }).click();
    await expect(app.getByRole("dialog", { name: "dilemma" }).getByText(GIST)).toBeVisible();
    await look("Dictionary, a word of the passage");
    await closeAll();
    // The passage is still selected, with a More menu of its own.
    await app.keyboard.press("Escape");
    await expect(app.getByRole("toolbar", { name: say("Actions for the selection") })).toHaveCount(0);
    await readerControls();
    await button("More").click();
    await button("Words").click();
    const words = app.getByRole("region", { name: say("Words") });
    await expect(words.getByText("dilemma").first()).toBeVisible();
    await look("Dictionary, the words beside the page");
    await words.getByRole("button", { name: say("Close panel") }).click();
    await readerControls();
    await button("More").click();
    await button("Translation").click();
    await expect(app.getByRole("dialog", { name: say("Translation") })).toBeVisible();
    await look("Dictionary, the choice of a translation on the page");
    await closeAll();
    await home();
    await command("Dictionary: saved words");
    await expect(app.getByRole("dialog").getByText("dilemma").first()).toBeVisible();
    await look("Dictionary, the words");
    await closeAll();
    const page = await pluginPage("Dictionary");
    await expect(page).toBeVisible();
    await lookThrough("Dictionary, settings with a model");
  });

  test("Sentence Reader", async () => {
    await read();
    await readerControls();
    await button("Start reading by sentence or paragraph").click();
    const bar = app.getByRole("toolbar", { name: say("Read by sentence or paragraph") });
    await expect(bar).toBeVisible();
    await button("Next sentence", undefined, bar).click();
    await look("Sentence Reader, the bar");
  });

  test("Reminders", async () => {
    const page = await pluginPage("Reminders");
    await button("New reminder", undefined, page).click();
    const title = page.getByRole("textbox", { name: say("Title") });
    await expect(title).toBeVisible();
    await lookThrough("Reminders, a new one");
    await button("Weekly", undefined, page).click();
    await title.fill("Read chapter 4");
    await lookThrough("Reminders, a weekly one");
    await button("Save", undefined, page).click();
    const saved = page.getByRole("button", { name: /^Read chapter 4/ });
    await expect(saved).toBeVisible();
    await lookThrough("Reminders, the list");
    await saved.click();
    await lookThrough("Reminders, one of them");
  });

  test("Image Background", async () => {
    const page = await pluginPage("Image Background");
    await app.standIns.queue("dialog.open", [writePng(join(files, "Harbour.png"), 320, 200, [60, 110, 150])]);
    await button("New theme", undefined, page).click();
    await expect(page.getByRole("textbox", { name: say("Theme name") })).toBeVisible();
    await lookThrough("Image Background, a new theme");
    await button("Save and use", undefined, page).click();
    await expect(page.getByRole("button", { name: /^Harbour/ })).toBeVisible();
    await lookThrough("Image Background, the themes");
    await page.getByRole("button", { name: /^Harbour/ }).click();
    await lookThrough("Image Background, a theme");
  });

  test("Calibre Import", async () => {
    const page = await pluginPage("Calibre Import");
    await app.standIns.queue("dialog.open", [calibreLibrary(files)]);
    await button("Choose Calibre library…", undefined, page).click();
    await expect(page.getByText(say("Import finished"))).toBeVisible({ timeout: 30_000 });
    await lookThrough("Calibre Import, finished");
  });

  test("Open Library", async () => {
    await cover(BOOKS.refactoring.title).click({ button: "right" });
    await app.getByRole("menuitem", { name: say("Book info") }).click();
    const details = app.getByRole("dialog");
    await details.getByRole("button", { name: say("Information", "starts") }).click();
    await lookThrough("Open Library, before");
    await details.getByRole("button", { name: /Open Library/ }).click();
    await expect(details.getByText("1999", { exact: true })).toBeVisible();
    await lookThrough("Open Library, a book looked up");
  });

  test("Read-aloud Voices", async () => {
    const page = await pluginPage("Read-aloud Voices");
    const provider = page.getByRole("combobox", { name: say("Provider") });
    for (const vendor of ["ElevenLabs", "OpenAI", /MiMo/]) {
      await provider.click();
      await app.getByRole("listbox").getByRole("option", { name: vendor }).first().click();
      await lookThrough(`Read-aloud Voices, ${vendor instanceof RegExp ? "MiMo" : vendor}`);
    }
  });

  /** A page of Customize, by the row that leads to it. */
  const customize = async (page: string): Promise<Locator> => {
    const dialog = await settings("Customize");
    await button(page, undefined, dialog).click();
    await expect(dialog.getByRole("heading", { name: say(page), level: 1 })).toBeVisible();
    return dialog;
  };
  const shelfView = async (choose: (view: Locator) => Promise<void>) => {
    await button("Shelf view").click();
    await choose(app.getByRole("dialog").last());
    await app.keyboard.press("Escape");
  };
  /** The contents beside the page, which stay as they were from one reading to the next. */
  const contents = async (open: boolean) => {
    await readerControls();
    const toggle = button("Table of contents");
    if ((await toggle.getAttribute("aria-pressed")) !== String(open)) await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", String(open));
  };
  const goal = () => app.getByRole("region", { name: say("Today’s goal") });

  test("Daily Goal, wherever it can stand", async () => {
    const listed = await run([raBinary(), "--data-dir", app.profile.dataDir, "books", "list", "--json"], REPO_ROOT);
    const { books } = JSON.parse(listed) as { books: { id: string; title: string }[] };
    const refactoring = books.find(({ title }) => title === BOOKS.refactoring.title)!.id;
    await commitHistory(app, [
      ...[6, 5, 4, 3, 2, 1].map((day) => sitting(refactoring, dayAgo(day), 30 + day * 4)),
      sitting(refactoring, dayAgo(0), 12),
    ]);
    const places = await customize("On the app’s pages");
    const switches = places.getByRole("switch", { name: say("Today’s goal") });
    await expect(switches.first()).toBeVisible();
    for (let at = 0; at < (await switches.count()); at++)
      if ((await switches.nth(at).getAttribute("aria-checked")) === "false") await switches.nth(at).click();
    await lookThrough("places, the app’s pages");
    await closeAll();
    await expect(goal().getByRole("progressbar")).toBeVisible({ timeout: 20_000 });
    await look("places, Daily Goal on the shelf");
    for (const page of ["Stats", "Agent"]) {
      await button(page).click();
      await expect(goal().getByRole("progressbar")).toBeVisible({ timeout: 20_000 });
      await look(`places, Daily Goal on ${page}`);
    }
  });

  test("More Groupings and Reading Time on the shelf", async () => {
    await read();
    await home();
    // Installed for it, so it is on from the start.
    await look("places, the time left under a book");
    await shelfView(async (view) => {
      await view
        .getByRole("group", { name: say("Group by") })
        .getByRole("button", { name: say("Language") })
        .click();
      await look("places, the shelf’s view");
    });
    await look("places, the shelf by language");
    await shelfView(async (view) => {
      await view
        .getByRole("group", { name: say("Group by") })
        .getByRole("button", { name: say("Publisher") })
        .click();
    });
    await look("places, the shelf by publisher");
  });

  test("Reading Time in the reader", async () => {
    const page = await customize("Reader header & footer");
    const shown = page.getByRole("switch", { name: say("Show header and footer") });
    if ((await shown.getAttribute("aria-checked")) === "false") await shown.click();
    await page
      .getByRole("list", { name: say("Not shown") })
      .getByRole("listitem")
      .filter({ has: app.getByRole("button", { name: say("Time left in chapter") }) })
      .getByRole("button", { name: say("Show {{item}}") })
      .click();
    await lookThrough("places, the reader’s header and footer");
    await closeAll();
    await read();
    await contents(false);
    await app.keyboard.press(" ");
    await expect(button("Back to shelf")).toHaveCount(0);
    await expect(app.getByLabel(say("Footer"))).toHaveText(/\d/, { timeout: 60_000 });
    await look("places, time left in the chapter");
    await contents(true);
    await expect(app.getByRole("button", { name: /^Chapter 3/ }).first()).toHaveText(/\d+\D*$/, { timeout: 60_000 });
    await look("places, the time each chapter takes");
    await contents(false);
  });

  test("Dictionary beside the words and in the search", async () => {
    const plugins = await settings("Plugins");
    await button("Dictionary", "starts", plugins).click();
    await plugins.getByRole("switch", { name: say("Show right away when I select") }).click();
    await look("places, what shows right away");
    await closeAll();
    await read();
    await contents(false);
    await selectPassage(app, DILEMMA, "dilemma");
    await expect(app.getByText(GIST)).toBeVisible();
    await look("places, a word’s meaning beside it");
    await button("Look up").click();
    await expect(app.getByRole("dialog").getByText(DEFINITION)).toBeVisible();
    await closeAll();
    await app.keyboard.press("Escape");
    await home();
    await app.keyboard.press("ControlOrMeta+K");
    const palette = app.getByRole("dialog");
    await palette.getByRole("combobox").fill("dilem");
    await expect(palette.getByRole("group", { name: say("Saved words") })).toBeVisible();
    await look("places, saved words in the search");
  });

  test("Open Library for the books selected", async () => {
    await button("More").click();
    await button("Select books").click();
    await button("Select all").click();
    await button("More actions").click();
    const lookUp = app.getByRole("menuitem", { name: say("Look up in Open Library") });
    await expect(lookUp).toBeVisible();
    await look("places, what can be done with the selected books");
    await lookUp.click();
    const dialog = app.getByRole("dialog", { name: "Open Library" });
    await expect(dialog.getByRole("button", { name: BOOKS.berger.title })).toHaveCount(0);
    await expect(dialog.getByText(BOOKS.berger.title)).toBeVisible({ timeout: 20_000 });
    await look("places, the selected books looked up");
    await closeAll();
    await button("Done").click();
  });

  test("Question Ideas at the message fields", async () => {
    await navigation()
      .getByRole("button", { name: say("Agent") })
      .click();
    const main = app.getByRole("main");
    await button("Add", undefined, main).click();
    await expect(button("Question ideas")).toBeVisible();
    await look("places, the message field’s +");
    await button("Question ideas").click();
    const ideas = app.getByRole("dialog", { name: say("Question ideas") });
    await expect(ideas.getByRole("heading", { name: inLocale(ACROSS_BOOKS.title, worn.language) })).toBeVisible();
    await look("places, questions across the books");
    await closeAll();
    await home();
    await read();
    await button("Chat").click();
    const chat = app.getByRole("region", { name: say("Chat") });
    await button("Add", undefined, chat).click();
    await button("Question ideas").click();
    await look("places, the kinds of book");
    const practical = BOOK_SETS.find(({ id }) => id === "practical")!;
    await ideas.getByRole("button", { name: inLocale(practical.title, worn.language), exact: true }).click();
    await look("places, questions for a practical book");
    await ideas.getByRole("button", { name: inLocale(practical.questions, worn.language)[0]! }).click();
    await expect(ideas).toHaveCount(0);
    await look("places, the question in the field");
  });
});
