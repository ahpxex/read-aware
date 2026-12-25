/** Long answers as they are written, and hundreds of books coming in at once. */
import { afterAll, beforeAll, describe, test } from "bun:test";
import { expect, type LaunchedApp, metric } from "@ahpx/understudy";
import { writeLibrary } from "../../sandbox/books";
import { answerBackgroundWork, connectModel, isLibrarian } from "../ai";
import { FakeModel, lastUserText } from "../fake-model";
import { launchReadAware } from "../readaware";
import { BOOKS, coverOf, goTo } from "../ui";
import { settled, typeSlowly } from "./actions";
import { PERF_BOOKS, PERF_CACHE, perfBook } from "./books";
import { within } from "./limits";

/** 12,000 characters of headings, lists, tables and code. */
const LONG_ANSWER = Array.from(
  { length: 40 },
  (_, part) =>
    `## Part ${part}\n\nThe **tension** in this chapter comes from _what is not said_: the letter, the lamp, and the \`door\` left open. Each of them returns later.\n\n- first point about the scene\n- second point about the reader\n\n| Who | What |\n| --- | --- |\n| Ann | leaves |\n| Bo | waits |\n\n\`\`\`ts\nconst part = ${part};\n\`\`\`\n\n`,
).join("");

describe("a conversation with long answers", () => {
  let app: LaunchedApp;
  const model = FakeModel.start();
  answerBackgroundWork(model);
  model.respond(
    (request) => isLibrarian(request) && lastUserText(request).startsWith("Tell me"),
    { text: LONG_ANSWER },
    { paceMs: 4 },
  );

  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.berger.file] });
    await connectModel(app, model);
    await goTo(app, "Agent");
    await settled(app);
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
  });

  test("answers are shown as they are written, without a pause", async () => {
    const page = app.getByRole("main");
    const answers = [];
    for (let asked = 1; asked <= 3; asked++) {
      await page.getByRole("textbox").first().fill(`Tell me more, ${asked}`);
      const answered = await app.measure(() => app.keyboard.press("Enter"), {
        // Its own, and the question's.
        until: page.getByRole("button", { name: "Copy message" }).nth(2 * asked - 1),
        settle: 500,
        timeout: 60_000,
      });
      answers.push(answered);
    }
    within("a long answer", answers, { time: 6_000, pause: 100, late: 0.1 });
    within("type below long answers", await app.measure(() => typeSlowly(app, "and the lamp"), { settle: 300 }), {
      pause: 80,
    });
  });
});

describe("books coming in", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.berger.file] });
    await settled(app);
    await Bun.sleep(3_000);
  });
  afterAll(() => app?.close());

  const BOOKS_AT_ONCE = 300;
  test("300 books at once, with the shelf at hand meanwhile", async () => {
    const files = writeLibrary(PERF_CACHE, {
      count: BOOKS_AT_ONCE,
      chapters: 20,
      kilobytes: 300,
      megabytes: 0,
      seed: 7,
    });
    await app.standIns.queue("dialog.open", files);
    const imported = await app.measure(() => app.getByRole("button", { name: "Import", exact: true }).click(), {
      // The button waits for the import: off once it began, on again once the last book is in.
      until: () => {
        const page = globalThis as { importBegan?: boolean };
        const button = document.querySelector<HTMLButtonElement>('button[aria-label="Import"]')!;
        page.importBegan ||= button.disabled;
        return page.importBegan && !button.disabled;
      },
      settle: 3_000,
      timeout: 90_000,
    });
    within("import 300 books", imported, { time: 6_000, pause: 150, late: 0.1 });
  });

  for (const name of ["plainText", "scan"] as const) {
    test(`one large book: ${name}`, async () => {
      await app.standIns.queue("dialog.open", [await perfBook(name)]);
      const imported = await app.measure(() => app.getByRole("button", { name: "Import", exact: true }).click(), {
        until: coverOf(app, PERF_BOOKS[name].title),
        settle: 2_000,
        timeout: 60_000,
      });
      within(`import ${name}`, imported, { time: 800, pause: 120 });
    });
  }

  test("the app is at rest once they are in", async () => {
    await settled(app);
    const { load } = await app.cpu(4_000);
    metric("idle after an import: processor", load, { unit: "ratio", max: 0.08 });
    await expect(app).toHaveLoggedNoErrors();
  });
});
