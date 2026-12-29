/**
 * The stats page over a real store: a history of many books, told day by day,
 * and the same history told the same on two devices, however it came to them.
 *
 * The rules are checked for every order in specs/stats; here they hold of the
 * app itself, the store, the sync and the page together.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, test } from "@ahpx/understudy";
import { writeLibrary } from "../sandbox/books";
import { seededRandom } from "./fault-proxy";
import { type Device, FaultyRelay } from "./faulty-sync";
import { launchReadAware, raBinary, REPO_ROOT, run } from "./readaware";
import { commitHistory, type DomainDraft } from "./seams";
import { dayAgo, finish, highlight, note, openStats, read, readStats, remove } from "./stats-page";
import { bookPage, escapeRegExp, showReaderControls } from "./ui";

/** Small books, made once per machine. */
const library = (count: number) =>
  writeLibrary(join(REPO_ROOT, "target/e2e-books"), { count, chapters: 2, kilobytes: 2, megabytes: 0, seed: 7 });

type Listed = { id: string; title: string };
/** The books of a device, by title: the file's number is in it. */
async function booksOf(app: LaunchedApp): Promise<Listed[]> {
  const listed = await run([raBinary(), "--data-dir", app.profile.dataDir, "books", "list", "--json"], REPO_ROOT);
  const { books } = JSON.parse(listed) as { books: Listed[] };
  const number = ({ title }: Listed) => title.slice(-5);
  return books.map(({ id, title }) => ({ id, title })).sort((a, b) => number(a).localeCompare(number(b)));
}

/** The name of a day as the page writes it, in the language the tests run in. */
const longDay = (date: Date) => date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
const monthOf = (date: Date) => date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
const shortMonth = (date: Date) => date.toLocaleDateString("en-US", { month: "short" });

/** Goes to a month through the row beside the page, the year first. */
async function openMonth(app: App, date: Date): Promise<void> {
  const periods = app.getByRole("navigation", { name: "Year and months" });
  await periods.getByRole("button", { name: "Whole year" }).click();
  const year = app.getByRole("heading", { name: String(date.getFullYear()), level: 2 });
  while ((await year.count()) === 0) await app.getByRole("button", { name: "Previous year" }).click();
  await periods.getByRole("button", { name: shortMonth(date), exact: true }).click();
  await expect(app.getByRole("heading", { name: monthOf(date), level: 2 })).toBeVisible();
}

/** Leaves the book for the page it was opened from. */
async function closeBook(app: App): Promise<void> {
  await expect(async () => {
    await showReaderControls(app);
    await app.getByRole("button", { name: "Back to shelf" }).click({ timeout: 3_000 });
    await expect(bookPage(app)).toHaveCount(0, { timeout: 3_000 });
  }).toPass();
}

describe("a season of reading", () => {
  let app: LaunchedApp;
  let books: Listed[];
  /** The middle of the month before this one: a whole month, whatever today is. */
  const middle = dayAgo(new Date().getDate() + 13);
  const from = (days: number) => {
    const date = new Date(middle);
    date.setDate(date.getDate() + days);
    return date;
  };

  beforeAll(async () => {
    app = await launchReadAware({ library: library(12) });
    books = await booksOf(app);
    const [a, b, c, gone] = books as [Listed, Listed, Listed, Listed];
    await commitHistory(app, [
      read(a.id, from(-5), 30),
      read(a.id, from(-4), 40),
      read(a.id, from(-3), 20),
      highlight(a.id, from(-3), "A line worth a second look."),
      note(a.id, from(-3), "Another line.", "What I thought of it."),
      read(b.id, from(0), 45),
      read(a.id, from(0), 25),
      read(c.id, from(0), 1),
      read(b.id, from(1), 60),
      read(b.id, from(2), 60),
      read(gone.id, from(4), 90),
      highlight(gone.id, from(4), "A line of a book that is gone."),
      // Brought in from another app: long before anything was read here.
      highlight(c.id, new Date(middle.getFullYear() - 3, 4, 6, 12), "An old line."),
      finish(b.id),
      remove(gone.id),
    ]);
    // What is read at a start is what the store holds.
    app = await app.restart();
    await openStats(app);
  });
  afterAll(() => app?.close());

  test("a month is told day by day, with what was marked, and apart from it the time of a book since removed", async () => {
    await openMonth(app, middle);
    const [a, b, c] = books as [Listed, Listed, Listed];
    const page = app.getByRole("main");
    await expect(page.getByText(`2 days in a row with “${b.title}”, 2h in all.`)).toBeVisible();
    await expect(
      page.getByText(`Began “${b.title}”, 45m. Read “${a.title}”, 25m. Also leafed through “${c.title}”.`),
    ).toBeVisible();
    await expect(page.getByText(`Began “${a.title}”, 30m.`)).toBeVisible();
    await expect(page.getByText("A line worth a second look.")).toBeVisible();
    await expect(page.getByText("What I thought of it.")).toBeVisible();
    await expect(page.getByText("Another 1h 30m went to books no longer in your library.")).toBeVisible();
    await expect(page.getByText("A line of a book that is gone.")).toHaveCount(0);
  });

  test("the chart draws the month, tells of the day pointed at, and leads to it", async () => {
    await app.getByRole("button", { name: "Chart", exact: true }).click();
    await expect(app.getByText("Read on 6 days, 4h 41m in all. The longest was", { exact: false })).toBeVisible();
    const day = app.getByRole("button", { name: new RegExp(`^${escapeRegExp(longDay(from(0)))}, 1h 11m, `) });
    await day.hover();
    await expect(app.getByText(`${longDay(from(0))}: 1h 11m, `, { exact: false })).toBeVisible();
    await day.click();
    await expect(app.getByText("Also leafed through", { exact: false })).toBeInViewport();
    // Asked for once, it stays.
    await app.getByRole("button", { name: "Previous month" }).click();
    await app.getByRole("button", { name: "Next month" }).click();
    await expect(app.getByRole("button", { name: "Hide chart" })).toBeVisible();
    await app.getByRole("button", { name: "Hide chart" }).click();
    await expect(day).toHaveCount(0);
  });

  test("a year has its months and its books, and the page leads back to the first mark", async () => {
    const [a, b] = books as [Listed, Listed];
    const periods = app.getByRole("navigation", { name: "Year and months" });
    await openMonth(app, middle);
    await periods.getByRole("button", { name: "Whole year" }).click();
    await expect(app.getByRole("heading", { name: "Read this year" })).toBeVisible();
    await expect(
      app.getByRole("button", { name: new RegExp(`^${escapeRegExp(a.title)} 4 days · 1h 55m`) }),
    ).toBeVisible();
    await expect(
      app.getByRole("button", { name: new RegExp(`^${escapeRegExp(b.title)} 3 days · 2h 45m Finished`) }),
    ).toBeVisible();
    await expect(app.getByText("1 more only leafed through.")).toBeVisible();

    const said = await readStats(app);
    const first = new Date(middle.getFullYear() - 3, 4, 6, 12);
    assert([...said.keys()].at(-1)).toBe(monthOf(first));
    assert(said.get(monthOf(first))).toContain("An old line.");
  });

  test("a book named in the diary opens, and closing it leads back to where the page stood", async () => {
    const [a] = books as [Listed];
    await openMonth(app, middle);
    const began = app.getByText(`Began “${a.title}”, 30m.`);
    await began.scrollIntoViewIfNeeded();
    await began.getByRole("link").click();
    await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 20_000 });
    await closeBook(app);
    await expect(app.getByRole("heading", { name: monthOf(middle), level: 2 })).toBeVisible();
    await expect(began).toBeInViewport();
  });

  test("nothing went wrong on the way", async () => {
    // WebKitGTK says this of a load still open when an app quits, as this one did to restart: its network process goes first.
    const quitting = /^ERROR: WebKit encountered an internal error\. This is a WebKit bug\.$/;
    await expect(app).toHaveLoggedNoErrors({ except: [quitting] });
  });
});

describe("two devices with a messy history each", () => {
  /** The first has books 0–39 and the second 25–59: fifteen of them are in both, each imported on its own. */
  const files = library(60);
  const [OF_FIRST, OF_SECOND] = [files.slice(0, 40), files.slice(25)];
  let relay: FaultyRelay;
  let first: Device;
  let second: Device;
  /** The minutes read of each book, by its title, on every device together; and the books removed. */
  const minutes = new Map<string, number>();
  const removed = new Set<string>();
  const wasRead = (title: string, count: number) => minutes.set(title, (minutes.get(title) ?? 0) + count);

  /** Half a year of one reader's habits, and of their changes of mind. */
  function habits(books: readonly Listed[], seed: number, sessions: number): DomainDraft[] {
    const random = seededRandom(seed);
    const drafts: DomainDraft[] = [];
    for (let nth = 0; nth < sessions; nth += 1) {
      const { id, title } = books[Math.floor(random() * books.length)]!;
      const date = dayAgo(1 + Math.floor(random() ** 2 * 170));
      // Some only opened for a moment, and lengths that are often the same.
      const length = [1, 10, 10, 30, 45, 120][Math.floor(random() * 6)]!;
      drafts.push(read(id, date, length));
      wasRead(title, length);
      const roll = random();
      if (roll < 0.15) drafts.push(highlight(id, date, `Passage ${seed}-${nth}.`));
      else if (roll < 0.2) drafts.push(note(id, dayAgo(Math.floor(random() * 170)), `Quote ${seed}-${nth}.`, "Why."));
      else if (roll < 0.25) drafts.push(finish(id));
      else if (roll < 0.28) drafts.push(finish(id, false));
    }
    return drafts;
  }

  /** Syncs until both have what the other had: what one sends may make the other change something. */
  async function syncBoth(): Promise<void> {
    // Two libraries with their files, over seven hundred requests in all: seconds here, more than a minute on a slow runner.
    for (const device of [first, second, first, second]) await device.syncNow({ timeout: 180_000 });
  }

  /** What both devices say, which must be the same, and add up to all that was read on either. */
  async function expectAllToldOnBoth(): Promise<string> {
    const [here, there] = await Promise.all([readStats(first.app), readStats(second.app)]);
    assert([...there]).toEqual([...here]);
    const years = [...here].filter(([title]) => /^\d{4}$/.test(title)).map(([, text]) => text);
    const told = (pattern: RegExp) =>
      years.reduce((sum, text) => {
        const [, hours = "0", rest = "0"] = pattern.exec(text) ?? [];
        return sum + Number(hours) + Number(rest) / 60;
      }, 0);
    const wereRead = (gone: boolean) =>
      [...minutes].reduce((sum, [title, count]) => (removed.has(title) === gone ? sum + count / 60 : sum), 0);
    // From twenty hours on the page says whole ones, for each year.
    const rounding = years.length / 2 + 0.05;
    assert(Math.abs(told(/Read on \d+ days?, (\d+)h(?: (\d+)m)? in all\./) - wereRead(false))).toBeLessThan(rounding);
    assert(Math.abs(told(/Another (\d+)h(?: (\d+)m)? went to books/) - wereRead(true))).toBeLessThan(rounding);
    return [...here.values()].join("\n");
  }

  beforeAll(async () => {
    relay = await FaultyRelay.start();
    [first, second] = await Promise.all([
      relay.device("first", { library: OF_FIRST }),
      relay.device("second", { library: OF_SECOND }),
    ]);
    const [onFirst, onSecond] = await Promise.all([booksOf(first.app), booksOf(second.app)]);
    // Only of books the other device has not: what becomes of two copies of one is another matter.
    const [goneHere, goneThere] = [onFirst.slice(0, 3), onSecond.slice(-3)];
    for (const { title } of [...goneHere, ...goneThere]) removed.add(title);
    await Promise.all([
      commitHistory(first.app, [...habits(onFirst, 1, 300), ...goneHere.map(({ id }) => remove(id))]),
      commitHistory(second.app, [...habits(onSecond, 2, 300), ...goneThere.map(({ id }) => remove(id))]),
    ]);
    await Promise.all([first.restart(), second.restart()]);
  }, 120_000);
  afterAll(async () => {
    await relay?.stop();
  });

  test("after a sync both tell the same: all that was read on either, and no book twice", async () => {
    await first.connect("new", { awaitFirstSync: false });
    await second.connect("existing", { awaitFirstSync: false });
    await syncBoth();
    const [here, there] = [await booksOf(first.app), await booksOf(second.app)];
    assert(there).toEqual(here);
    assert(here).toHaveLength(60 - removed.size);

    await Promise.all([openStats(first.app), openStats(second.app)]);
    const said = await expectAllToldOnBoth();
    assert(said).toContain("Passage 1-");
    assert(said).toContain("Passage 2-");
  }, 300_000);

  test("a book removed on one device while the other reads and marks it: a page left open tells of it once both are back", async () => {
    const [book, kept] = (await booksOf(first.app)).slice(8, 10) as [Listed, Listed];
    for (const { lane } of [first, second]) lane.offline = true;
    await commitHistory(first.app, [read(book.id, dayAgo(2), 20), remove(book.id)]);
    await commitHistory(second.app, [
      read(book.id, dayAgo(2), 40),
      highlight(book.id, dayAgo(2), "Marked too late."),
      read(kept.id, dayAgo(2), 200),
      highlight(kept.id, dayAgo(2), "Marked in time."),
    ]);
    wasRead(book.title, 60);
    wasRead(kept.title, 200);
    removed.add(book.title);
    // The second device tells what it knows, without being opened again.
    await openMonth(second.app, dayAgo(2));
    await expect(second.app.getByText("Marked too late.")).toBeVisible();

    for (const { lane } of [first, second]) lane.offline = false;
    await openMonth(first.app, dayAgo(2));
    await expect(first.app.getByText("Marked in time.")).toHaveCount(0);
    // Settings lie over the page, which stays where it was.
    await syncBoth();
    await expect(first.app.getByText("Marked in time.")).toBeVisible({ timeout: 20_000 });
    await expect(second.app.getByText("Marked too late.")).toHaveCount(0, { timeout: 20_000 });
    const said = await expectAllToldOnBoth();
    assert(said).not.toContain("Marked too late.");
  }, 120_000);
});
