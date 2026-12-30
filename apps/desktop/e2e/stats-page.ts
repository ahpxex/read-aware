/** The stats page as a reader goes through it, and histories for it to tell. */
import { type App, expect } from "@ahpx/understudy";
import type { DomainDraft } from "./seams";

/** Opens the stats from the shelf. */
export async function openStats(app: App): Promise<void> {
  await app.getByRole("button", { name: "Stats" }).click();
  await expect(app.getByRole("navigation", { name: "Year and months" })).toBeVisible({ timeout: 20_000 });
}

/**
 * The words of the page `periods` stands on. Not those of its pictures: a book whose cover is still
 * on its way from another device shows the first letter of its title in its place.
 */
function wordsBeside(periods: Element): string {
  const page = periods.parentElement!.cloneNode(true) as Element;
  for (const picture of page.querySelectorAll('[aria-hidden="true"]')) picture.remove();
  return page.textContent ?? "";
}

/** What the page says of each period, from the latest back to the first, by what it is headed. */
async function goBack(app: App, unit: "year" | "month", said: Map<string, string>): Promise<void> {
  const before = app.getByRole("button", { name: `Previous ${unit}` });
  const heading = app.getByRole("heading", { level: 2 }).first();
  // The page alone: the bar above it tells of a sync under way, on one device and not on the other.
  const page = app.getByRole("navigation", { name: "Year and months" });
  for (;;) {
    const title = await heading.innerText();
    // The marks of a month are read as it is shown, and its days told with them.
    if (unit === "month") await expect(app.getByRole("main").locator("ol, p").first()).toBeAttached();
    said.set(title, await page.evaluate(wordsBeside));
    if (!(await before.isEnabled())) return;
    await before.click();
    await expect(heading).not.toHaveText(title);
  }
}

/** All the page says: every year and every month it leads to. */
export async function readStats(app: App): Promise<Map<string, string>> {
  const said = new Map<string, string>();
  const periods = app.getByRole("navigation", { name: "Year and months" });
  const next = app.getByRole("button", { name: "Next year" });
  await periods.getByRole("button", { name: "Whole year" }).click();
  while (await next.isEnabled()) await next.click();
  await goBack(app, "year", said);
  await periods.getByRole("button", { name: "Whole year" }).click();
  while (await next.isEnabled()) await next.click();
  await periods.getByRole("button").nth(1).click();
  await goBack(app, "month", said);
  await periods.getByRole("button", { name: "Whole year" }).click();
  while (await next.isEnabled()) await next.click();
  return said;
}

/** The local day so many days ago. */
export function dayAgo(count: number): Date {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - count);
  return date;
}

const pad = (value: number) => String(value).padStart(2, "0");
const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** A session of so many minutes. */
export function read(bookId: string, date: Date, minutes: number): DomainDraft {
  const ms = minutes * 60_000;
  return {
    type: "book.sessionRecorded",
    payload: {
      bookId,
      ms,
      startedAt: date.getTime(),
      endedAt: date.getTime() + ms,
      localDay: dayKey(date),
      localHour: date.getHours(),
    },
  };
}

export function highlight(bookId: string, date: Date, text: string): DomainDraft {
  return {
    type: "highlight.created",
    payload: { highlightId: crypto.randomUUID(), bookId, text, color: "yellow", createdAt: date.toISOString() },
  };
}

export function note(bookId: string, date: Date, quotedText: string, body: string): DomainDraft {
  return {
    type: "note.created",
    payload: { noteId: crypto.randomUUID(), bookId, quotedText, body, createdAt: date.toISOString() },
  };
}

export const finish = (bookId: string, finished = true): DomainDraft => ({
  type: "book.finished",
  payload: { bookId, finished },
});
export const remove = (bookId: string): DomainDraft => ({ type: "book.removed", payload: { bookId } });
