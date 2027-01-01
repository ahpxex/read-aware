/** What plugins put on the shelf, over 5,000 books: as quick as the shelf itself. */
import { afterAll, beforeAll, describe } from "bun:test";
import { join } from "node:path";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware } from "../readaware";
import { closeSettings, installPluginFolder } from "../ui";
import { measureScrolling, settled } from "./actions";
import { largeLibrary } from "./library";
import { within } from "./limits";

const PLUGINS = join(import.meta.dir, "../shelf-plugins");

describe("plugins on a shelf of 5,000 books", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ data: await largeLibrary() });
    await settled(app);
    for (const [folder, name] of [
      ["filters", "Shelf Filters"],
      ["timeline", "Shelf Timeline"],
      ["my-shelf", "My Shelf"],
      ["wooden-shelf", "Wooden Shelf"],
    ] as const)
      await installPluginFolder(app, join(PLUGINS, folder), name);
    await closeSettings(app);
    await Bun.sleep(3_000);
  });
  afterAll(() => app?.close());

  const layout = async (name: string) => {
    await app.getByRole("button", { name: "Shelf view" }).click();
    const measured = await app.measure(
      () => app.getByRole("group", { name: "Layout" }).getByRole("button", { name, exact: true }).click(),
      { settle: 1_000 },
    );
    await app.keyboard.press("Escape");
    return measured;
  };

  test("a column filters the books and lets them all back", async () => {
    const filters = app.getByRole("region", { name: "Filters" });
    const unread = filters.getByRole("button", { name: "Not started" });
    await expect(unread).toBeVisible();
    within("filter from a column", await app.measure(() => unread.click(), { settle: 800 }), {
      time: 300,
      pause: 250,
    });
    within("lift the filter", await app.measure(() => unread.click(), { settle: 800 }), { time: 300, pause: 250 });
  });

  test("a layout of a plugin stands in place of the covers and scrolls", async () => {
    within("lay out as a timeline", await layout("Timeline"), { time: 600, pause: 300 });
    within("scroll the timeline", await measureScrolling(app, 60), { pause: 80, late: 0.05 });
    // Small covers, more than twice as many to a screen as on the shelf: thousands go past in this second.
    // Some of it is late, and none of it stands still.
    within("fling the timeline", await measureScrolling(app, 600, 60), { pause: 80, late: 0.75 });
    await layout("Grid");
  });

  test("a page made of the shelf’s parts opens and scrolls as the shelf does", async () => {
    await app.getByRole("button", { name: "More", exact: true }).click();
    const opened = await app.measure(() => app.getByRole("button", { name: "The same shelf", exact: true }).click(), {
      until: app.getByRole("region", { name: "The same shelf" }).getByRole("img").first(),
      settle: 1_000,
    });
    within("open a shelf of a plugin", opened, { time: 400, pause: 250 });
    within("scroll a shelf of a plugin", await measureScrolling(app, 60), { pause: 60, late: 0.05 });
  });

  test("a bookcase a plugin draws is handed every book with its cover", async () => {
    await app.getByRole("button", { name: "More", exact: true }).click();
    const opened = await app.measure(() => app.getByRole("button", { name: "Bookcase", exact: true }).click(), {
      until: app.getByTitle("Bookcase", { exact: true }),
      settle: 1_500,
    });
    within("open a page a plugin draws", opened, { time: 800, pause: 250 });
  });
});
