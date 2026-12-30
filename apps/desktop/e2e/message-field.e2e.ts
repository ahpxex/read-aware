/**
 * The plate a message is written on: it lies over the end of the conversation,
 * which scrolls away under it and stands clear of it once read to the end. The
 * same plate is on the Agent page, in a book's chat and in a thread opened from
 * the notes. What it is measured by is the app's own layout, in its own webview.
 */
import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { expect, type LaunchedApp, type Locator } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, isCompanion, isLibrarian } from "./ai";
import { FakeModel, lastUserText } from "./fake-model";
import { launchReadAware } from "./readaware";
import { BOOKS, DILEMMA, goTo, goToChapter3, openBook, openReaderPanel, selectPassage } from "./ui";

const QUESTION = "What does he mean?";
const LAST = "That is all he says about it.";
const PARAGRAPH =
  "Before each change, make the place easy to change, and then make the easy change. Every step stays small, and one can stop after any of them without a week at stake. ".repeat(
    3,
  );
const LONG = [...Array.from({ length: 12 }, () => PARAGRAPH), LAST].join("\n\n");

describe("the message field", () => {
  let app: LaunchedApp;
  const model = FakeModel.start();
  answerBackgroundWork(model);
  const field = (place: Locator) => place.getByRole("textbox", { name: "Message" });

  /** Where the plate and the conversation behind it are, with the conversation scrolled to `at` (0 its start, 1 its end). */
  const measure = (place: Locator, at: number) =>
    field(place).evaluate((element, at) => {
      // The plate is a surface without a role of its own.
      const plate = element.closest(".bg-plate")!;
      const scrolls = (node: Element) => /auto|scroll/.test(getComputedStyle(node).overflowY);
      let around = plate.parentElement!;
      let conversation: Element | undefined;
      while (!conversation) {
        conversation = [...around.querySelectorAll("*")].find((node) => scrolls(node) && !plate.contains(node));
        around = around.parentElement!;
      }
      conversation.scrollTop = at * (conversation.scrollHeight - conversation.clientHeight);
      const box = plate.getBoundingClientRect();
      const paragraphs = [...conversation.querySelectorAll("p")].map((node) => node.getBoundingClientRect());
      const over = document.elementFromPoint(box.left + box.width / 2, box.top + 4);
      return {
        plateTop: box.top,
        plateBottom: box.bottom,
        plateLeft: box.left,
        windowBottom: window.innerHeight,
        conversationBottom: conversation.getBoundingClientRect().bottom,
        // Words are drawn as far as the conversation goes; the plate is what is seen there.
        plateIsOver: over !== null && plate.contains(over),
        shadow: getComputedStyle(plate).boxShadow,
        // The end of an answer is the buttons under it, where it has some.
        lastBottom: Math.max(
          ...[...conversation.querySelectorAll("p, button")].map((node) => node.getBoundingClientRect().bottom),
        ),
        textLeft: paragraphs.at(-1)!.left,
        scrollable: conversation.scrollHeight - conversation.clientHeight,
      };
    }, at);

  /** The conversation goes on under the plate, and its end does not. */
  async function expectToFloat(place: Locator): Promise<void> {
    const midway = await measure(place, 0.5);
    assert(midway.scrollable).toBeGreaterThan(200);
    assert(midway.conversationBottom).toBeGreaterThan(midway.plateTop + 8);
    assert(midway.plateIsOver).toBe(true);
    assert(midway.shadow).not.toBe("none");
    assert(midway.plateBottom).toBeLessThan(midway.windowBottom);
    const end = await measure(place, 1);
    assert(end.plateTop - end.lastBottom).toBeGreaterThanOrEqual(12);
  }

  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
    await connectModel(app, model);
    for (const agent of [isLibrarian, isCompanion])
      model.respond((request) => agent(request) && lastUserText(request).includes(QUESTION), { text: LONG });
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
  });

  test("a long answer on the Agent page scrolls away under it, in line with it", async () => {
    await goTo(app, "Agent");
    const main = app.getByRole("main");
    await field(main).fill(QUESTION);
    // Enabled once the conversation is there to be written in.
    await main.getByRole("button", { name: "Send" }).click();
    await expect(main.getByText(LAST)).toBeAttached();
    await expect(main.getByRole("button", { name: "Regenerate response" })).toBeAttached();
    await expectToFloat(main);
    const { plateLeft, textLeft } = await measure(main, 1);
    assert(Math.abs(plateLeft - textLeft)).toBeLessThan(0.5);
  });

  test("a question asked stands at the top of the page, with nothing to scroll past its short answer", async () => {
    const main = app.getByRole("main");
    const short = "In a word?";
    model.respond((request) => isLibrarian(request) && lastUserText(request).includes(short), { text: "Small steps." });
    await field(main).fill(short);
    await field(main).press("Enter");
    await expect(main.getByText("Small steps.")).toBeVisible();
    await expect(main.getByRole("button", { name: "Regenerate response" })).toBeVisible();
    const place = () =>
      main.getByText(short, { exact: true }).evaluate((element) => {
        let conversation = element.parentElement!;
        while (!/auto|scroll/.test(getComputedStyle(conversation).overflowY))
          conversation = conversation.parentElement!;
        return {
          below: conversation.scrollHeight - conversation.clientHeight - conversation.scrollTop,
          fromTop: element.getBoundingClientRect().top - conversation.getBoundingClientRect().top,
        };
      });
    // The page glides there.
    await expect(async () => {
      const { below, fromTop } = await place();
      assert(below).toBeLessThanOrEqual(1);
      // Sixteen, but for the part of a pixel that scrolling is rounded to.
      assert(fromTop).toBeGreaterThan(15);
      assert(fromTop).toBeLessThan(48);
    }).toPass();
  });

  test("it grows with what is written, up to a limit, and is one line again once it is sent", async () => {
    const main = app.getByRole("main");
    const height = async () => (await field(main).boundingBox())!.height;
    const under = async () =>
      (await main.getByRole("button", { name: "Send" }).boundingBox())!.y -
      ((await field(main).boundingBox())!.y + (await height()));
    const line = await height();
    assert(await under()).toBeLessThan(0);
    await field(main).fill(PARAGRAPH);
    // The words take the whole width, and the buttons go under them.
    assert(await height()).toBeGreaterThan(line * 1.5);
    assert(await under()).toBeGreaterThanOrEqual(0);
    await field(main).fill(LONG);
    assert(await height()).toBeLessThanOrEqual(161);
    await expect(main.getByRole("button", { name: "Send" })).toBeInViewport();
    // The conversation gives the room up, and its end is still clear of the plate.
    const end = await measure(main, 1);
    assert(end.plateBottom).toBeLessThan(end.windowBottom);
    assert(end.plateTop - end.lastBottom).toBeGreaterThanOrEqual(12);
    await field(main).fill("");
    assert(await height()).toBe(line);
    assert(await under()).toBeLessThan(0);
  });

  test("a book's chat scrolls away under it, passage and all", async () => {
    await goTo(app, "Library");
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    await selectPassage(app, DILEMMA, "the dilemma");
    await app.getByRole("button", { name: "Talk this over" }).click();
    const chat = app.getByRole("region", { name: "Chat" });
    await field(chat).fill(QUESTION);
    await field(chat).press("Enter");
    await expect(chat.getByRole("button", { name: "Regenerate response" })).toBeAttached();
    // The passage stays on the plate for the next question.
    await expect(chat.getByRole("button", { name: "Remove passage" })).toBeVisible();
    await expectToFloat(chat);
  });

  test("so does a thread opened from the notes", async () => {
    const notes = await openReaderPanel(app, "Notes");
    await notes.getByRole("button", { name: new RegExp(QUESTION.replace("?", "\\?")) }).click();
    const thread = app.getByRole("group", { name: "Conversation about this place" });
    await expect(thread.getByText(LAST)).toBeAttached();
    await expectToFloat(thread);
  });
});
