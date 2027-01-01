/**
 * Every screen of the desktop app, one after another, for a picture of each:
 * `bun run shots desktop` (scripts/shots.ts). It checks no more than that the
 * screens are there; the phones' walk (phone-layout.ts) also measures them.
 */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { addConversations } from "../conversations";
import { LANGUAGES, type Say, speaking } from "../languages";
import { sessions } from "../perf/history";
import { type Look, lookName, looksOr, picture } from "../pictures";
import { launchReadAware, raBinary, REPO_ROOT, run } from "../readaware";
import { rest, scrollTo } from "../screens";
import { commitHistory } from "../seams";
import { bookPage, BOOKS, BUILT_IN_PLUGINS, DILEMMA, selectPassage } from "../ui";

const SECTIONS = [
  ...["General", "Reading", "AI", "Plugins", "Appearance", "Customize"],
  ...["Shortcuts", "Account", "Data & Sync", "About"],
];
/** What leads to the pages one level down, by the section it is in. */
const SUBPAGES = {
  AI: ["Saved questions", "Web search"],
  // What plugins add to the app's pages is listed only when one does: plugins.e2e.ts.
  Customize: [
    ...["Primary navigation", "Shelf header", "Agent message field"],
    ...["Reader header", "Selection menu", "Chat message field", "Reader header & footer"],
  ],
  About: ["More diagnostics"],
};
const NOTE = "The smells are the reason, not the rule.";
const CONVERSATIONS = ["What Ivan believes", "Books by Martin Fowler"];

/** What some words of today's app were before, for the walk over an older version (`--against`). */
const BEFORE: Record<string, string> = { Conversations: "Threads" };
/** Says a word of this version's catalogs: today's, or the one it was before. */
const sayingEither =
  (say: Say): Say =>
  (english, how) => {
    try {
      return say(english, how);
    } catch (error) {
      if (!BEFORE[english]) throw error;
      return say(BEFORE[english], how);
    }
  };

/** Days with reading in the library, most of a year. */
const DAYS = 300;

/** A library with conversations, for the app to start from. */
async function library(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "readaware-shots-"));
  await run([raBinary(), "--data-dir", dir, "init"], REPO_ROOT);
  const books = [BOOKS.refactoring.file, BOOKS.karamazov.file, BOOKS.berger.file];
  await run([raBinary(), "--data-dir", dir, "import", ...books], REPO_ROOT);
  const db = new Database(join(dir, "read-aware.db"));
  try {
    addConversations(db, CONVERSATIONS);
  } finally {
    db.close();
  }
  return dir;
}

const looks = looksOr([{ language: "en", theme: "light" }]);

describe.each(looks.map((worn) => [lookName(worn), worn] as const))("the desktop in %s", (_, worn: Look) => {
  let app: LaunchedApp;
  let data = "";
  let say: Say = sayingEither(speaking("en"));
  const button = (name: string, how?: "starts", within: App | Locator = app) =>
    within.getByRole("button", { name: say(name, how) }).first();
  /** A book's cover: its title is not first in every language. */
  const cover = (title: string | RegExp) =>
    app
      .getByRole("button", { name: typeof title === "string" ? title : new RegExp(title.source.replace("^", "")) })
      .first();
  const navigation = () => app.getByRole("navigation", { name: say("Primary navigation") });

  const look = async (screen: string) => {
    await rest(app);
    await picture(app, "desktop", worn, screen);
  };
  /** Looks at a page or a dialog from its top to its end, a screenful at a time. */
  const lookThrough = async (screen: string) => {
    for (let step = 0; step < 12 && (await scrollTo(app, step)); step++) await look(`${screen} (${step + 1})`);
  };
  const closeAll = async () => {
    await expect(async () => {
      if ((await app.getByRole("dialog").count()) > 0) await app.keyboard.press("Escape");
      await expect(app.getByRole("dialog")).toHaveCount(0, { timeout: 700 });
    }).toPass();
  };
  const page = async (name: "Library" | "Agent" | "Notes") => {
    const entry = navigation().getByRole("button", { name: say(name) });
    await entry.click();
    await expect(entry).toHaveAttribute("aria-current", "page");
  };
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
  };
  /** Puts the notices away, so that the next picture has only its own. */
  const dismissNotices = async () => {
    const close = app.getByRole("status").getByRole("button", { name: say("Dismiss") });
    await expect(async () => {
      if ((await close.count()) > 0) await close.first().click();
      await expect(close).toHaveCount(0, { timeout: 300 });
    }).toPass();
  };
  /** Back to the shelf from wherever a test stopped, so that one failure is one. */
  const home = async () => {
    await expect(async () => {
      if ((await app.getByRole("dialog").count()) > 0) await app.keyboard.press("Escape");
      else if (await button("Done").isVisible()) await button("Done").click();
      else if ((await navigation().count()) === 0) {
        await readerControls();
        await button("Back to shelf").click();
      }
      await expect(app.getByRole("dialog")).toHaveCount(0, { timeout: 700 });
      await expect(navigation()).toBeVisible({ timeout: 700 });
      await page("Library");
    }).toPass({ timeout: 20_000 });
  };

  beforeAll(async () => {
    data = await library();
    app = await launchReadAware({ data, errors: "any" });
    const listed = await run([raBinary(), "--data-dir", data, "books", "list", "--json"], REPO_ROOT);
    const ids = (JSON.parse(listed) as { books: { id: string }[] }).books.map(({ id }) => id);
    await commitHistory(app, sessions(ids, DAYS, 1));
    // Reading time is read when the app starts, and then kept as it is read.
    await app.reload();
    const general = await settings("General");
    await general.getByRole("combobox", { name: say("Language") }).click();
    await app.getByRole("option", { name: LANGUAGES[worn.language], exact: true }).click();
    say = sayingEither(speaking(worn.language));
    await expect(button("Close settings")).toBeVisible();
    const theme = button(worn.theme === "dark" ? "Dark" : "Light", undefined, await settings("Appearance"));
    await theme.click();
    await expect(theme).toHaveAttribute("aria-pressed", "true");
    await closeAll();
  });
  afterAll(async () => {
    await app?.close();
    rmSync(data, { recursive: true, force: true });
  });
  beforeEach(home);

  test("the shelf, its menus and its dialogs", async () => {
    await look("the shelf");
    await button("More").click();
    await look("the More menu");
    await button("Select books").click();
    await cover(BOOKS.berger.title).click();
    await look("the bar of a selection");
    await button("Edit selected books").click();
    await lookThrough("the edit of several books");
    await closeAll();
    await button("Done").click();

    await button("Shelf view", "starts").click();
    await look("the shelf's view");
    await button("List").click();
    await app.keyboard.press("Escape");
    await expect(button("List")).toHaveCount(0);
    await look("the shelf as a list");
    await button("Shelf view", "starts").click();
    await button("Grid").click();
    await app.keyboard.press("Escape");
    await expect(button("Grid")).toHaveCount(0);

    await cover(BOOKS.karamazov.title).click({ button: "right" });
    await look("a book's menu");
    await app.getByRole("menuitem", { name: say("Book info") }).click();
    await lookThrough("a book's details");
    await button("Edit").click();
    await lookThrough("the edit of a book");
    await closeAll();
    await button("Search").click();
    await look("the search");
    await app.keyboard.type("ref");
    await look("the search, with results");
    await closeAll();
  });

  test("the reader and what opens beside and over the page", async () => {
    await read();
    await readerControls();
    await look("the reader's controls");
    await button("Table of contents").click();
    await look("the reader's contents");
    await app.getByRole("button", { name: "Chapter 3 Bad Smells in Code", exact: true }).click();
    await expect(bookPage(app).getByRole("heading", { name: /^Chapter 3\s*Bad Smells in Code$/ })).toBeInViewport();
    await look("a page of a book");
    await selectPassage(app, DILEMMA, "dilemma");
    await look("the menu of a selection");
    await button("Add a note").click();
    const note = app.getByRole("textbox", { name: say("Your note") });
    await note.fill(NOTE);
    await look("the note's editor");
    await note.press("ControlOrMeta+Enter");
    await expect(note).toHaveCount(0);
    await readerControls();
    await button("Notes").click();
    await look("the reader's notes");
    await button("Close notes").click();
    await readerControls();
    await button("Chat").click();
    await look("the reader's chat");
    await button("Close chat").click();
    await readerControls();
    await button("Search this book").click();
    await app.keyboard.type("dilemma");
    // The note is found at once, the text of the book after it.
    await expect(app.getByRole("button", { name: /Now comes the dilemma/ })).toBeVisible({ timeout: 20_000 });
    await expect(app.locator("p").filter({ has: app.getByRole("status") })).toHaveCount(0, { timeout: 20_000 });
    await look("the search of a book");
    await closeAll();
    await readerControls();
    await button("Reading appearance").click();
    for (const name of ["Text", "Layout", "Page"]) {
      await app.getByRole("tab", { name: say(name) }).click();
      await look(`the reader's appearance, ${name}`);
    }
    await app.getByRole("tab", { name: say("Layout") }).click();
    await button("Advanced typography").click();
    await look("the reader's appearance, exact values");
  });

  test("the Agent, the notes and the stats", async () => {
    await page("Agent");
    await look("the Agent page");
    await button("Conversations").click();
    await look("the conversations");
    await app.getByRole("option", { name: CONVERSATIONS[0] }).click();
    await look("a conversation");
    await page("Notes");
    await lookThrough("the notes");
    await button("Import from another app").click();
    await look("the import of notes");
    await closeAll();
    await page("Library");
    await button("Stats").click();
    await lookThrough("the stats of a year");
    // The month before is whole; in January it is in the year before.
    const periods = app.getByRole("navigation", { name: say("Year and months") }).getByRole("button");
    if ((await periods.count()) > 2) await periods.nth(2).click();
    else {
      await button("Previous year").click();
      await periods.nth(1).click();
    }
    await expect(app.getByRole("main").getByRole("link").first()).toBeVisible();
    await lookThrough("the stats of a month");
    await button("Chart").click();
    await look("the stats of a month, with its chart");
  });

  for (const section of SECTIONS)
    test(`the settings: ${section}`, async () => {
      await settings(section);
      await lookThrough(`Settings, ${section}`);
    });

  for (const [section, ways] of Object.entries(SUBPAGES))
    test(`the pages under ${section}`, async () => {
      for (const way of ways) {
        await button(way, undefined, await settings(section)).click();
        await lookThrough(`Settings, ${section}, ${way}`);
        await closeAll();
      }
    });

  test("the pages of the settings' tabs and dialogs", async () => {
    const reading = await settings("Reading");
    for (const name of ["Layout", "Page", "Controls"]) {
      await reading.getByRole("tab", { name: say(name) }).click();
      await lookThrough(`Settings, Reading, ${name}`);
    }
    await reading.getByRole("tab", { name: say("Text") }).click();
    const sizes = reading.getByRole("group", { name: say("Font Size") });
    await sizes.getByRole("button").last().click();
    await look("Settings, Reading, the largest type");
    await sizes.getByRole("button", { name: say("Medium") }).click();
    await closeAll();
    const shortcut = button("Rebind {{label}}", "starts", await settings("Shortcuts"));
    await shortcut.click();
    await look("Settings, Shortcuts, new keys for one");
    await app.keyboard.press("Escape");
    await closeAll();
    await button("Connect account", undefined, await settings("Account")).click();
    await look("the connection of an account");
    await closeAll();
    await button("Export", undefined, await settings("Data & Sync")).click();
    await expect(app.getByRole("dialog", { name: say("Export a backup") })).toBeVisible();
    await look("the export of a backup");
  });

  for (const plugin of BUILT_IN_PLUGINS)
    test(`the page of ${plugin}`, async () => {
      const plugins = await settings("Plugins");
      await button(plugin, "starts", plugins).click();
      await expect(plugins.getByRole("heading", { name: say(plugin), level: 1 })).toBeAttached();
      await lookThrough(`Settings, ${plugin}`);
    });

  // Last, because what is deleted here is gone from the library, or was never saved.
  test("what is said when something is missing, and before and after something is deleted", async () => {
    await cover(BOOKS.berger.title).click({ button: "right" });
    await app.getByRole("menuitem", { name: say("Remove"), exact: true }).click();
    await look("the removal of a book");
    await closeAll();
    await button("More").click();
    await button("Select books").click();
    await button("Select all").click();
    await button("Remove selected").click();
    await look("the removal of several books");
    await closeAll();
    await button("Edit selected books").click();
    const tags = app.getByRole("combobox", { name: say("Add tags") });
    for (const tag of ["Craft", "Russia", "Questions"]) {
      await tags.fill(tag);
      await tags.press("Enter");
    }
    // Saved, the selection is done with.
    await button("Save", undefined, app.getByRole("dialog")).click();
    await expect(button("Done")).toHaveCount(0);
    await button("More").click();
    await button("Manage tags").click();
    await look("the tags of the library");
    await closeAll();

    await button("Export", undefined, await settings("Data & Sync")).click();
    const password = app.getByRole("textbox", { name: say("Backup password") });
    await password.fill("too short");
    await password.press("Enter");
    await look("a backup password that is too short");
    await app.keyboard.press("Escape");
    await closeAll();

    await button("Connect account", undefined, await settings("Account")).click();
    await button("Continue", undefined, app.getByRole("dialog").last()).click();
    const email = app.getByRole("textbox", { name: say("Email") });
    await email.press("Enter");
    await look("a sign-in without an address");
    await email.fill("reader@example.com");
    await button("Send sign-in link").click();
    await expect(app.locator("[role=alert], [role=status]").filter({ hasText: /\S/ }).first()).toBeVisible({
      timeout: 20_000,
    });
    await look("a sign-in link that was not sent");
    await dismissNotices();
    await closeAll();

    await page("Notes");
    await button("Delete").click();
    // Gone from the list; today a notice offers it back.
    await expect(app.getByRole("main").getByText(NOTE)).toHaveCount(0);
    await look("a note just deleted");
    await dismissNotices();
    await page("Agent");
    await button("Conversations").click();
    await app.getByRole("option", { name: CONVERSATIONS[1] }).hover();
    await app.keyboard.press("Shift+Delete");
    await expect(app.getByRole("option")).toHaveCount(1);
    await look("a conversation just deleted");
    await dismissNotices();
    await closeAll();

    await page("Library");
    await cover(BOOKS.karamazov.title).click({ button: "right" });
    await app.getByRole("menuitem", { name: say("Book info") }).click();
    await button("Edit").click();
    await app
      .getByRole("textbox", { name: say("Title") })
      .first()
      .fill("");
    await button("Save", undefined, app.getByRole("dialog")).click();
    await look("a book without a title");
  });
});
