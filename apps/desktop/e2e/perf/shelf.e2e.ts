/** The app's pages over years of use: 5,000 books, 5,000 marks and two years of reading. */
import { afterAll, beforeAll, describe } from "bun:test";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware } from "../readaware";
import { goTo } from "../ui";
import { measureScrolling, settled, shelfNavigation, typeSlowly } from "./actions";
import { libraryWithHistory } from "./library";
import { holds, within } from "./limits";

describe("5,000 books and two years of reading", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ data: await libraryWithHistory() });
    await settled(app);
    // The import panel gets ready once the shelf is quiet (useBookPickerWarmup).
    await Bun.sleep(3_000);
  });
  afterAll(() => app?.close());

  test("the shelf scrolls without late frames", async () => {
    within("scroll the shelf", await measureScrolling(app, 60), { pause: 60, late: 0.05 });
    within("fling the shelf", await measureScrolling(app, 600, 60), { pause: 80, late: 0.2 });
  });

  test("the shelf is sorted, grouped and laid out another way", async () => {
    await app.getByRole("button", { name: "Shelf view" }).click();
    const choose = (group: string, choice: string) =>
      app.measure(
        () => app.getByRole("group", { name: group }).getByRole("button", { name: choice, exact: true }).click(),
        { settle: 600 },
      );
    within("sort the shelf", [await choose("Sort by", "Title"), await choose("Sort by", "Author")], {
      time: 300,
      pause: 250,
    });
    within("group the shelf", [await choose("Group by", "Author"), await choose("Group by", "None")], {
      time: 300,
      pause: 250,
    });
    within("list the shelf", [await choose("Layout", "List"), await choose("Layout", "Grid")], {
      time: 300,
      pause: 250,
    });
    await app.keyboard.press("Escape");
  });

  test("the search box answers every key", async () => {
    const box = app.getByRole("dialog", { name: "Search everything…" });
    within(
      "open the search",
      await app.measure(() => app.keyboard.press("ControlOrMeta+K"), { until: box, settle: 300 }),
      { time: 200, pause: 150 },
    );
    within("type a search", await app.measure(() => typeSlowly(app, "lantern 04"), { settle: 400 }), { pause: 120 });
    await app.keyboard.press("Escape");
    await expect(box).toHaveCount(0);
  });

  test("the notes page opens, scrolls and is searched", async () => {
    const page = app.getByRole("main");
    const opened = await app.measure(() => shelfNavigation(app).getByRole("button", { name: "Notes" }).click(), {
      until: page.getByText(/^“?(?:Passage|Note) \d+/).first(),
      settle: 800,
    });
    within("open the notes", opened, { time: 400, pause: 250 });
    within("scroll the notes", await measureScrolling(app, 300), { pause: 80, late: 0.1 });
    await page.getByRole("button", { name: "Search highlights and notes" }).click();
    within("search the notes", await app.measure(() => typeSlowly(app, "passage 12"), { settle: 400 }), {
      pause: 120,
    });
    await expect(page.getByText(/Passage 12\d*\./).first()).toBeVisible();
    // What was drawn while scrolling is given back once the page rests.
    await Bun.sleep(10_000);
    holds("the notes at rest", await app.memory(), 800);
    within("leave the notes", await app.measure(() => goTo(app, "Library"), { settle: 500 }), {
      time: 200,
      pause: 150,
    });
  });

  test("the stats page opens", async () => {
    const heading = (year: number) => app.getByRole("heading", { name: String(year), exact: true });
    const now = new Date().getFullYear();
    const opened = await app.measure(() => app.getByRole("button", { name: "Stats" }).click(), {
      until: heading(now),
      settle: 800,
    });
    within("open the stats", opened, { time: 300, pause: 200 });
    // The year before is a whole one on any day; this one has next to nothing in the first of January.
    const year = await app.measure(() => app.getByRole("button", { name: "Previous year" }).click(), {
      until: heading(now - 1),
      settle: 800,
    });
    within("open a year of the stats", year, { time: 300, pause: 200 });
    const periods = app.getByRole("navigation", { name: "Year and months" });
    const month = await app.measure(() => periods.getByRole("button").nth(1).click(), {
      until: app.getByRole("main").getByRole("link").first(),
      settle: 800,
    });
    within("open a month of the stats", month, { time: 300, pause: 200 });
    await app.getByRole("button", { name: "Back to shelf" }).click();
  });

  test("nothing went wrong on the way", async () => {
    await expect(app).toHaveLoggedNoErrors();
  });
});
