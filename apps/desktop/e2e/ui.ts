/**
 * Fixture books and the ReadAware UI steps several end-to-end files share.
 * Names are the English UI's; `launchReadAware` starts the app in English.
 */
import { join } from "node:path";
import { type App, expect, Locator } from "@ahpx/understudy";
import { REPO_ROOT } from "./readaware";

const FIXTURES = join(REPO_ROOT, "packages/agent/fixtures");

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
 * Opens a book from the shelf, by its title or its located cover, and waits
 * until the reader has replaced the shelf (it fades out while the book loads)
 * and the page has content.
 */
export async function openBook(app: App, book: string | RegExp | Locator): Promise<void> {
  await (book instanceof Locator ? book : coverOf(app, book)).click();
  await expect(app.getByRole("navigation", { name: "Primary navigation" })).toHaveCount(0, { timeout: 20_000 });
  await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 20_000 });
}

/**
 * Shows the reader's top bar unless it shows already. Space toggles it, so
 * pressing blindly could hide it instead.
 */
export async function showReaderControls(app: App): Promise<void> {
  const back = app.getByRole("button", { name: "Back to shelf" });
  if (await back.isVisible()) return;
  await app.keyboard.press(" ");
  await expect(back).toBeVisible();
}

/**
 * Opens a reader side panel (contents or notes) from the top bar unless it is
 * open. A closed panel stays mounted beside the page, so "open" is its
 * toggle's pressed state and the panel on screen.
 */
export async function openReaderPanel(app: App, panel: "Table of contents" | "Notes"): Promise<Locator> {
  const region = app.getByRole("region", { name: panel });
  await showReaderControls(app);
  const toggle = app.getByRole("button", { name: panel, exact: true });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(region).toBeInViewport();
  return region;
}

/** Closes a reader side panel with its close button. */
export async function closeReaderPanel(app: App, panel: "Table of contents" | "Notes"): Promise<void> {
  const region = app.getByRole("region", { name: panel });
  await region.getByRole("button", { name: panel === "Notes" ? "Close notes" : "Close contents" }).click();
  await expect(region).not.toBeInViewport();
}

/** The reader's "page / pages · percent" line of the top bar. */
export async function readerPosition(app: App): Promise<{ page: number; pages: number }> {
  await showReaderControls(app);
  const line = app.getByText(/^\d+ \/ \d+ · \d+%$/);
  await expect(line).toBeVisible();
  const [, page, pages] = (await line.innerText()).match(/^(\d+) \/ (\d+)/) ?? [];
  return { page: Number(page), pages: Number(pages) };
}

/** Leaves the reader for the shelf. */
export async function backToShelf(app: App): Promise<void> {
  await showReaderControls(app);
  await app.getByRole("button", { name: "Back to shelf" }).click();
  await expect(app.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();
}

/** Closes the open book, if one is open, and any dialog over the shelf. */
export async function leaveReader(app: App): Promise<void> {
  const shelf = app.getByRole("navigation", { name: "Primary navigation" });
  if ((await shelf.count()) === 0) await backToShelf(app);
  while ((await app.getByRole("dialog").count()) > 0) await app.keyboard.press("Escape");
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
}

/**
 * Opens Settings at one of its sections, by its name in the section list, and
 * waits for the section's page. A page's heading may differ from its name in
 * the list (Theme opens Appearance), so the list's current entry tells.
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
 * The plugins embedded in the app (`plugin_bundled.rs`), by the names Settings
 * lists them under. WebDAV Sync is not one: it comes from the marketplace.
 */
export const BUILT_IN_PLUGINS = [
  "Calibre Import",
  "Dictionary",
  "Editorial Themes",
  "Image Background",
  "Open Library",
  "RSS Reader",
  "Sentence Reader",
  "TTS Voices",
];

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

/** Closes Settings with its close button. */
export async function closeSettings(app: App): Promise<void> {
  const settings = app.getByRole("dialog", { name: "Settings" });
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
