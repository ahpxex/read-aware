/** The app's search through the text of 300 long books, all of them read here: 150 million characters. */
import { afterAll, beforeAll, describe } from "bun:test";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { NEEDLE } from "../../sandbox/books";
import { launchReadAware } from "../readaware";
import { settled, typeSlowly } from "./actions";
import { libraryReadThrough } from "./library";
import { within } from "./limits";

describe("search through 300 long books", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ data: await libraryReadThrough() });
    await settled(app);
    await Bun.sleep(3_000);
  }, 600_000);
  afterAll(() => app?.close());

  const box = () => app.getByRole("dialog", { name: "Search everything…" });
  const inBooks = () => box().getByRole("group", { name: "In the books" }).getByRole("option");
  async function search(words: string, until: ReturnType<typeof inBooks>) {
    await app.keyboard.press("ControlOrMeta+K");
    await expect(box()).toBeVisible();
    const typed = await app.measure(() => typeSlowly(app, words), { until, settle: 400, timeout: 30_000 });
    await app.keyboard.press("Escape");
    await expect(box()).toHaveCount(0);
    return typed;
  }

  test("a word that three books hold is found in all the text there is", async () => {
    const typed = [];
    for (let time = 0; time < 3; time++) typed.push(await search(NEEDLE, inBooks().filter({ hasText: NEEDLE }).nth(2)));
    // From the first key: fourteen of them, 90 ms apart, and the pause the search waits for.
    within("find a rare word in 300 books", typed, { time: 4_000, pause: 120 });
  });

  test("a word on every page is found at once", async () => {
    const typed = [];
    for (let time = 0; time < 3; time++) typed.push(await search("remembered", inBooks().first()));
    within("find a common word in 300 books", typed, { time: 3_000, pause: 120 });
  });

  test("the typing stays smooth while the books are read through", async () => {
    await app.keyboard.press("ControlOrMeta+K");
    await expect(box()).toBeVisible();
    // Each pause begins a search through every book, which the next letters then give up.
    const typed = await app.measure(
      async () => {
        for (const words of ["quick", "silver", "ines"]) {
          await typeSlowly(app, words);
          await Bun.sleep(450);
        }
      },
      { settle: 400 },
    );
    within("type on while 300 books are searched", typed, { pause: 120 });
    await app.keyboard.press("Escape");
  });

  test("nothing went wrong on the way", async () => {
    await expect(app).toHaveLoggedNoErrors();
  });
});
