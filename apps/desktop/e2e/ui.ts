/**
 * Fixture books and the ReadAware UI steps several end-to-end files share.
 * Names are the English UI's; `launchReadAware` starts the app in English.
 */
import { expect as assert } from "bun:test";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, Locator } from "@ahpx/understudy";
import { REPO_ROOT } from "./readaware";
import { commitDrafts } from "./seams";

const FIXTURES = join(REPO_ROOT, "packages/agent/fixtures");

/**
 * The address of a cover the app stores: its own scheme, which WebView2 on
 * Windows serves as an `http` host.
 */
export const STORED_COVER = /^(?:rablob:\/\/|http:\/\/rablob\.)localhost\/cover\//;

/** EPUB fixtures and how the shelf names them. */
export const BOOKS = {
  /** English; its images were stripped from the fixture, so pages show no pictures. */
  refactoring: {
    file: join(FIXTURES, "refactoring.epub"),
    title: "Refactoring: Improving the Design of Existing Code",
    author: "Martin Fowler",
  },
  /** Chinese, with its cover and illustrations. */
  karamazov: {
    file: join(FIXTURES, "karamazov.epub"),
    title: /^卡拉马佐夫兄弟/,
    author: "陀思妥耶夫斯基(fyodor Dostoyevsky)",
  },
  /** Chinese, small. */
  berger: {
    file: join(FIXTURES, "berger.epub"),
    title: /^如何用提问解决问题/,
    author: "沃伦·贝格尔",
  },
} as const;

/**
 * A book on the shelf, in either layout: the cover button of the grid
 * ("<title> cover") or the row of the list ("<title> <author> <status>", with
 * "cover <title>" after the title when the book has no cover image).
 */
export function coverOf(app: App, title: string | RegExp): Locator {
  const source = typeof title === "string" ? `${escapeRegExp(title)}(?: |$)` : title.source.replace(/^\^/, "");
  return app.getByRole("button", { name: new RegExp(`^${source}`) });
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The book's pages: foliate-js renders them in an iframe inside closed shadow roots. */
export function bookPage(app: App): Locator {
  return app.locator("iframe").frame();
}

/**
 * Clicks the middle of some words of a paragraph, as a reader presses a passage
 * they marked to open what it holds, or the line drawn just past them: under
 * the words, or to the right of a vertical column.
 */
export async function clickWords(paragraph: Locator, words: string, on: "words" | "line" = "words"): Promise<void> {
  const at = await paragraph.evaluate((element, wanted) => {
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes: Array<{ node: Node; start: number }> = [];
    let text = "";
    while (walker.nextNode()) {
      nodes.push({ node: walker.currentNode, start: text.length });
      text += walker.currentNode.textContent ?? "";
    }
    const at = text.indexOf(wanted);
    if (at < 0) return null;
    const middle = at + Math.floor(wanted.length / 2);
    const holder = nodes.findLast(({ start }) => start <= middle);
    if (!holder) return null;
    const range = element.ownerDocument.createRange();
    range.setStart(holder.node, middle - holder.start);
    range.setEnd(holder.node, middle - holder.start + 1);
    const letter = range.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const x = letter.left + letter.width / 2 - box.left;
    const y = letter.top + letter.height / 2 - box.top;
    const vertical = getComputedStyle(element).writingMode.startsWith("vertical");
    return {
      words: { x, y },
      line: vertical ? { x: letter.right + 1 - box.left, y } : { x, y: letter.bottom + 1 - box.top },
    };
  }, words);
  if (!at) throw new Error(`The paragraph has no “${words}”.`);
  await paragraph.click({ position: at[on] });
}

/** Waits until the text of a book opened here is stored, which happens in the background: the agent's search reads that. */
export async function textStored(app: App, title: string): Promise<void> {
  await expect(async () => {
    const books = await app.invoke<{ id: string; title: string }[]>("library_load");
    const opened = books.find((book) => book.title === title);
    const state = await app.invoke<{ finalized: boolean } | null>("book_text_state", { bookId: opened?.id });
    assert(state?.finalized).toBe(true);
  }).toPass({ timeout: 30_000 });
}

/**
 * Opens a book from the shelf, by its title or its located cover, and waits
 * until the reader has replaced the shelf (it fades out while the book loads)
 * and the page has content.
 */
export async function openBook(app: App, book: string | RegExp | Locator): Promise<void> {
  await (book instanceof Locator ? book : coverOf(app, book)).click();
  await expect(app.getByRole("navigation", { name: "Primary navigation" })).toHaveCount(0, { timeout: 20_000 });
  // A page may be a word and no element.
  await expect(bookPage(app).locator("body:not(:empty)").first()).toBeAttached({ timeout: 20_000 });
}

/**
 * Shows the reader's top bar unless it shows already. Space toggles it, so
 * pressing blindly could hide it instead.
 */
export async function showReaderControls(app: App): Promise<void> {
  const back = app.getByRole("button", { name: "Back to shelf" });
  await expect(async () => {
    if (await back.isVisible()) return;
    // A book that is only just opening does not hear the key yet.
    await app.keyboard.press(" ");
    await expect(back).toBeVisible({ timeout: 2_000 });
  }).toPass();
}

/**
 * Opens a reader side panel (contents or notes) from the reader's controls
 * unless it is open, and returns it. On a desktop a closed panel stays mounted
 * beside the page, so "open" is its toggle's pressed state and the panel on
 * screen. On a phone the panel is a sheet: a dialog named after it, which
 * hides the controls behind it while it is open.
 */
export async function openReaderPanel(app: App, panel: "Table of contents" | "Notes"): Promise<Locator> {
  const region = app.getByRole("region", { name: panel });
  const sheet = app.getByRole("dialog", { name: panel });
  if ((await sheet.count()) > 0) return sheet;
  await showReaderControls(app);
  const toggle = app.getByRole("button", { name: panel, exact: true });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  let opened = region;
  await expect(async () => {
    if ((await sheet.count()) > 0) {
      opened = sheet;
      return;
    }
    await expect(toggle).toHaveAttribute("aria-pressed", "true", { timeout: 1_000 });
    await expect(region).toBeInViewport({ timeout: 1_000 });
  }).toPass();
  await expect(opened).toBeVisible();
  return opened;
}

/** Closes a reader side panel with its close button. */
export async function closeReaderPanel(app: App, panel: "Table of contents" | "Notes"): Promise<void> {
  const region = app.getByRole("region", { name: panel });
  await region.getByRole("button", { name: panel === "Notes" ? "Close notes" : "Close contents" }).click();
  await expect(region).not.toBeInViewport();
}

/** The way back a jump in the open book offers, over the page. */
export function jumpReturn(app: App): Locator {
  return app.getByRole("group", { name: "Return to where you were" });
}

/**
 * The way back lies over the text, so it goes by itself, with nothing pressed
 * and nothing touched; the book stays where the jump led.
 */
export async function expectJumpReturnToLeave(app: App): Promise<void> {
  await expect(jumpReturn(app)).toBeVisible();
  // It stays long enough to be read and pressed (8 s), and no longer.
  await Bun.sleep(3_000);
  await expect(jumpReturn(app)).toBeVisible();
  await expect(jumpReturn(app)).toHaveCount(0, { timeout: 15_000 });
}

/** The reader's "page / pages · percent" line of the top bar. */
export async function readerPosition(app: App): Promise<{ page: number; pages: number }> {
  const line = app.getByText(/^\d+ \/ \d+ · \d+%$/);
  let position = { page: Number.NaN, pages: Number.NaN };
  // Turning a page hides the controls: seen on their way out, they are gone before the line is read.
  await expect(async () => {
    await showReaderControls(app);
    await expect(line).toBeVisible({ timeout: 1_000 });
    const [, page, pages] = (await line.innerText()).match(/^(\d+) \/ (\d+)/) ?? [];
    position = { page: Number(page), pages: Number(pages) };
  }).toPass();
  return position;
}

/** The page after a book's last one. */
export function bookEnd(app: App, title: string | RegExp): Locator {
  const book = title instanceof RegExp ? title.source.replace(/^\^/, "") : `${escapeRegExp(title)}$`;
  return app.getByRole("region", { name: new RegExp(`^The end of ${book}`) });
}

/** From anywhere in the open book to its last page, by the position slider, and on past it. */
export async function readToTheEnd(app: App, title: string | RegExp): Promise<Locator> {
  await showReaderControls(app);
  const position = app.getByRole("slider", { name: "Reading position" });
  await position.press("End");
  await expect(position).toHaveAttribute("aria-valuetext", /· 100%$/);
  // The jump offers the way back; staying takes the keyboard back to the page.
  // A book opened where it was last read, on its last page, has no jump to make.
  const stay = jumpReturn(app).getByRole("button", { name: "Stay here" });
  await expect(stay)
    .toBeVisible({ timeout: 1_500 })
    .then(
      () => stay.click(),
      () => position.evaluate((slider) => (slider as HTMLElement).blur()),
    );
  const end = bookEnd(app, title);
  // The last tenth of a percent can be a page or two.
  await expect(async () => {
    await app.keyboard.press("ArrowDown");
    await expect(end).toBeVisible({ timeout: 1_500 });
  }).toPass();
  return end;
}

/** Leaves the reader for the shelf. */
export async function backToShelf(app: App): Promise<void> {
  // Turning a page hides the controls: seen on their way out, they are gone before the click.
  await expect(async () => {
    await showReaderControls(app);
    await app.getByRole("button", { name: "Back to shelf" }).click({ timeout: 3_000 });
  }).toPass();
  await expect(app.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();
}

/**
 * Closes the open book, if one is open, and any dialog over the shelf. A
 * dialog over the book (a phone's contents or notes sheet) closes first: it
 * hides the reader's controls.
 */
export async function leaveReader(app: App): Promise<void> {
  const shelf = app.getByRole("navigation", { name: "Primary navigation" });
  const closeDialogs = async () => {
    while ((await app.getByRole("dialog").count()) > 0) await app.keyboard.press("Escape");
  };
  if ((await shelf.count()) === 0) {
    await closeDialogs();
    await backToShelf(app);
  }
  await closeDialogs();
  await expect(shelf).toBeVisible();
}

/** Opens one of the primary sections: Library, Agent or Notes. */
export async function goTo(app: App, section: "Library" | "Agent" | "Notes"): Promise<void> {
  const button = app.getByRole("navigation", { name: "Primary navigation" }).getByRole("button", { name: section });
  await button.click();
  await expect(button).toHaveAttribute("aria-current", "page");
}

/** Opens chapter 3 of Refactoring from the table of contents, its first page in view. */
export async function goToChapter3(app: App) {
  const contents = await openReaderPanel(app, "Table of contents");
  await contents.getByRole("button", { name: "Chapter 3 Bad Smells in Code", exact: true }).click();
  await expect(contents).not.toBeInViewport();
  await expect(bookPage(app).getByRole("heading", { name: /^Chapter 3\s*Bad Smells in Code$/ })).toBeInViewport();
  await expectLayoutToRest(app);
}

/**
 * A chapter just opened is laid out once more when its fonts arrive, a tenth of
 * a second later. Words selected before that are let go of as they move: no
 * reader is so quick, but a test is.
 */
async function expectLayoutToRest(app: App): Promise<void> {
  const pages = () =>
    app
      .locator("foliate-view")
      .evaluate((view) => (view as HTMLElement & { renderer: { pages: number } }).renderer.pages);
  await expect(async () => {
    const before = await pages();
    await Bun.sleep(400);
    assert(await pages()).toBe(before);
  }).toPass();
}

/**
 * Opens Settings at one of its sections, by its name in the section list, and
 * waits for the section's page, which the list's current entry tells.
 */
export async function openSettings(app: App, section: string): Promise<Locator> {
  await app.keyboard.press("ControlOrMeta+,");
  const settings = app.getByRole("dialog", { name: "Settings" });
  const entry = settings
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name: section, exact: true });
  await entry.click();
  await expect(entry).toHaveAttribute("aria-current", "page");
  await expect(settings.getByRole("heading", { level: 1 })).toBeVisible();
  return settings;
}

/**
 * What leads to a page under a section of Settings. The info mark after a
 * row's title is named "About: " and the title, which Understudy 0.4 reads as
 * the title alone, so the row's own button is the first of that name.
 */
export function pageRow(settings: Locator, name: string): Locator {
  return settings.locator("[data-settings-page]").filter({ hasText: name }).first();
}

/**
 * Opens one of the pages under a section of Settings by the row or button that
 * leads to it, and waits for that page: `heading` names it where the way in
 * says something else.
 */
export async function openSettingsPage(app: App, section: string, way: string, heading = way): Promise<Locator> {
  const settings = await openSettings(app, section);
  await pageRow(settings, way).click();
  await expect(settings.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
  return settings;
}

/** Writes a saved question in Settings → AI → Saved questions, and leaves Settings. */
export async function saveQuestion(app: App, text: string): Promise<void> {
  const settings = await openSettingsPage(app, "AI", "Saved questions");
  await settings.getByRole("button", { name: "Add a question" }).click();
  await settings.getByRole("textbox", { name: "Question" }).fill(text);
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(settings.getByRole("button", { name: text })).toBeVisible();
  await closeSettings(app);
}

/** Settings → AI, where the connection form stands. */
export async function openModelSettings(app: App): Promise<Locator> {
  const settings = await openSettings(app, "AI");
  await expect(settings.getByRole("combobox", { name: "AI Provider" })).toBeVisible();
  return settings;
}

/**
 * A dialog that closes stays in the page through its exit animation (240 ms),
 * so a check right after the key press would pass either way: look once the
 * animation would be over.
 */
export async function expectStillOpen(dialog: Locator): Promise<void> {
  await Bun.sleep(DIALOG_EXIT_MS);
  await expect(dialog).toHaveCount(1);
}

const DIALOG_EXIT_MS = 500;

/**
 * Opens a plugin's own page in Settings from the Plugins list, by the name
 * the list shows, and waits for its heading.
 */
export async function openPluginPage(app: App, name: string): Promise<Locator> {
  const settings = await openSettings(app, "Plugins");
  await settings.getByRole("button", { name: new RegExp(`^${escapeRegExp(name)}`) }).click();
  await expect(settings.getByRole("heading", { name, level: 1 })).toBeVisible();
  return settings;
}

/**
 * The plugins embedded in the app (`plugin_bundled.rs`), by the names Settings
 * lists them under. The repository's others come from the marketplace
 * (`installRepoPlugin`).
 */
export const BUILT_IN_PLUGINS = [
  "Calibre Import",
  "Dictionary",
  "Editorial Themes",
  "Image Background",
  "Open Library",
  "Reminders",
  "RSS Reader",
  "Sentence Reader",
  "Read-aloud Voices",
];

/** The built-in plugins a phone lists: Calibre Import reads a folder only a computer has. */
export const PHONE_PLUGINS = BUILT_IN_PLUGINS.filter((name) => name !== "Calibre Import");

/**
 * Settings on a phone. The dialog is named after the page it shows, the
 * section list ("Settings") or a section's page, so it is found by its close
 * button.
 */
export function phoneSettings(app: App): Locator {
  return app.getByRole("dialog").filter({ has: app.getByRole("button", { name: "Close settings" }) });
}

/**
 * Opens Settings on a phone, from the More menu, at one of its sections. A
 * phone shows the section list first and a section's page in its place.
 */
export async function openPhoneSettings(app: App, section: string): Promise<Locator> {
  await app.getByRole("button", { name: "More" }).click();
  await app.getByRole("button", { name: "Settings" }).click();
  const settings = phoneSettings(app);
  const sections = settings.getByRole("navigation", { name: "Settings sections" });
  await sections.getByRole("button", { name: new RegExp(`^${escapeRegExp(section)}`) }).click();
  await expect(sections).toHaveCount(0);
  return settings;
}

/** Opens one of the pages under a section of Settings on a phone, by the row that leads to it. */
export async function openPhoneSettingsPage(app: App, section: string, way: string, heading = way): Promise<Locator> {
  const settings = await openPhoneSettings(app, section);
  await pageRow(settings, way).click();
  await expect(settings.getByRole("heading", { name: heading, level: 1 })).toBeAttached();
  return settings;
}

/**
 * Closes Settings with its close button, on a desktop or a phone (where the
 * dialog is named after the page it shows, see `phoneSettings`).
 */
export async function closeSettings(app: App): Promise<void> {
  const settings = phoneSettings(app);
  await settings.getByRole("button", { name: "Close settings" }).click();
  await expect(settings).toHaveCount(0);
}

/** Opens a book's details from its info button; the caller closes them. */
export async function openDetails(app: App, title: string | RegExp) {
  const name = typeof title === "string" ? `Info about ${title}` : new RegExp(`^Info about ${title.source.slice(1)}`);
  await app.getByRole("button", { name }).first().click();
  const details = app.getByRole("dialog", { name: "Book details" });
  await expect(details).toBeVisible();
  return details;
}

/** Closes the book details with their close button. */
export async function closeDetails(app: App): Promise<void> {
  const details = app.getByRole("dialog", { name: "Book details" });
  await details.getByRole("button", { name: "Close" }).click();
  await expect(details).toHaveCount(0);
}

/** Chapter 1's entry in the table of contents, and its heading on the page. */
export const CHAPTER_1 = "Chapter 1 Refactoring: A First Example";
export const CHAPTER_1_HEADING = /^Chapter 1\s*Refactoring: A First Example$/;
export const CHAPTER_3_HEADING = /^Chapter 3\s*Bad Smells in Code$/;

/**
 * The library's Notes section lists the highlight in Refactoring that begins
 * with `text`: under "All books" on a desktop, under the book on a phone.
 */
export function highlightListed(app: App, text: string): Locator {
  return app
    .getByRole("region", { name: new RegExp(`^(All books|${escapeRegExp(BOOKS.refactoring.title)})$`) })
    .getByRole("button", { name: new RegExp(`^“${escapeRegExp(text)}”`) });
}

/** Page turns a passage on the first pages of a chapter may need at a phone's width. */
const PHONE_PAGE_TURNS = 6;

/**
 * Selects `text` in the paragraph matching `passage` of the open chapter. At a
 * phone's width the passage may lie a page or two further on: turn until its
 * words can be selected, one turn at a time (a phone animates each turn and
 * drops a key pressed during it). The way back from a jump may lie over the
 * words for a while: a reader who wants to mark them sends it away.
 */
export async function selectPassage(app: App, passage: RegExp, text: string): Promise<void> {
  const paragraph = bookPage(app).getByText(passage);
  const stay = jumpReturn(app).getByRole("button", { name: "Stay here" });
  for (let turn = 0; ; ) {
    try {
      await paragraph.selectText({ text, timeout: 2_000 });
      return;
    } catch (error) {
      if (await stay.isVisible()) {
        await stay.click();
        await expect(jumpReturn(app)).toHaveCount(0);
        continue;
      }
      if (turn >= PHONE_PAGE_TURNS) throw error;
    }
    await app.keyboard.press("ArrowRight");
    turn += 1;
  }
}

/**
 * Highlights `text` in the paragraph matching `passage` on the first page of
 * Refactoring's chapter 3, with a note when one is given, and leaves the book.
 */
export async function highlight(app: App, passage: RegExp, text: string, note?: string): Promise<void> {
  await goTo(app, "Library");
  await openBook(app, BOOKS.refactoring.title);
  await goToChapter3(app);
  await selectPassage(app, passage, text);
  if (note === undefined) {
    await app.getByRole("button", { name: "Highlight", exact: true }).click();
  } else {
    await app.getByRole("button", { name: "Add a note" }).click();
    const editor = app.getByRole("group", { name: "Notes on this passage" });
    await editor.getByRole("textbox", { name: "Your note" }).fill(note);
    await editor.getByRole("textbox", { name: "Your note" }).press("ControlOrMeta+Enter");
    await expect(editor).toHaveCount(0);
  }
  await backToShelf(app);
}

/**
 * Installs the plugin built in `directory` through Settings, answering the
 * folder panel, and leaves its Plugins page open.
 */
export async function installPluginFolder(app: LaunchedApp, directory: string, name: string): Promise<Locator> {
  await app.standIns.queue("dialog.open", [directory]);
  const settings = await openSettings(app, "Plugins");
  await settings.getByRole("button", { name: "Install plugin" }).click();
  await app.getByRole("menuitem", { name: "From folder…" }).click();
  const consent = app.getByRole("dialog", { name: `Install ${name}?` });
  await consent.getByRole("button", { name: "Install", exact: true }).click();
  await expect(app.getByRole("status").filter({ hasText: `${name} installed and enabled` })).toBeVisible();
  return settings;
}

/**
 * Installs one of the repository's plugins that the app does not embed, as
 * `prepare` builds it: the marketplace distributes them.
 */
export async function installRepoPlugin(app: LaunchedApp, id: string, name: string): Promise<void> {
  await installPluginFolder(app, join(REPO_ROOT, "plugins", id, "dist"), name);
  await closeSettings(app);
}

/**
 * Stars and unstars Refactoring `count` times through the domain command, as a
 * long reading session's worth of changes (an odd count leaves it starred).
 */
export async function starRepeatedly(app: App, count: number): Promise<void> {
  const books = await app.invoke<Array<{ id: string; title: string }>>("library_load");
  const book = books.find(({ title }) => title === BOOKS.refactoring.title);
  if (!book) throw new Error("Refactoring is not on the shelf");
  const drafts = Array.from({ length: count }, (_, index) => ({
    type: "book.starred",
    payload: { bookId: book.id, starred: index % 2 === 0 },
  }));
  await commitDrafts(app, drafts, { timeout: 180_000 });
}

/** Whether Refactoring is starred in the app's store. */
export async function starred(app: App): Promise<boolean> {
  const books = await app.invoke<Array<{ title: string; starred?: boolean }>>("library_load");
  return books.find(({ title }) => title === BOOKS.refactoring.title)?.starred === true;
}

/** Paragraphs on the first page of chapter 3, and words in them to highlight. */
export const DILEMMA = /^Now comes the dilemma/;
export const FIRST_EDITION = /^When I was writing the first edition/;
export const BY_NOW = /^By now you have a good idea/;
