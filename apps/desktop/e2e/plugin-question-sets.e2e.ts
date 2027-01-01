/**
 * Question Ideas puts questions worth asking behind the "+" of the message
 * fields: the one chosen waits in the field for the reader to send.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, isCompanion, isLibrarian } from "./ai";
import { type ChatRequest, FakeModel, lastUserText, systemText } from "./fake-model";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  closeSettings,
  goTo,
  installRepoPlugin,
  openBook,
  openSettings,
  openSettingsPage,
  showReaderControls,
} from "./ui";

const NAME = "Question Ideas";
const ACTION = "Question ideas";
const ACROSS = "Which ideas keep coming back in my notes?";
const STEPS = "Turn this chapter into steps I can follow.";
const asks = (who: (request: ChatRequest) => boolean, question: string) => (request: ChatRequest) =>
  who(request) && lastUserText(request).includes(question);

describe("the Question Ideas plugin", () => {
  let app: LaunchedApp;
  let main: Locator;
  let chat: Locator;
  let ideas: Locator;
  const model = FakeModel.start();
  answerBackgroundWork(model);
  const field = (place: Locator) => place.getByRole("textbox", { name: "Message" });
  const button = (place: Locator | LaunchedApp, name: string) => place.getByRole("button", { name, exact: true });

  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
    main = app.getByRole("main");
    chat = app.getByRole("region", { name: "Chat" });
    ideas = app.getByRole("dialog", { name: ACTION });
    await installRepoPlugin(app, "question-sets", NAME);
    await connectModel(app, model);
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
  });

  test("on the Agent page they are about all the books, and the one chosen is the reader's to send", async () => {
    model.respond(asks(isLibrarian, ACROSS), { text: "Small steps, mostly." });
    await goTo(app, "Agent");
    await field(main).fill("Two things.");
    await button(main, "Add").click();
    await button(app, ACTION).click();
    await expect(ideas.getByRole("heading", { name: "Across my books" })).toBeVisible();
    await ideas.getByRole("button", { name: ACROSS }).click();
    await expect(ideas).toHaveCount(0);
    // After what was typed; the caret is there to go on writing.
    await expect(field(main)).toHaveValue(/^Two things\.\nWhich ideas keep coming back in my notes\?$/);
    await expect(field(main)).toBeFocused();
    assert(model.requests.filter(asks(isLibrarian, ACROSS))).toEqual([]);
    await app.keyboard.press("Enter");
    await expect(main.getByText("Small steps, mostly.")).toBeVisible();
  });

  test("in a book's chat they go by the kind of book, which is remembered with the question asked", async () => {
    model.respond(asks(isCompanion, STEPS), { text: "First, cover it with tests." });
    await goTo(app, "Library");
    await openBook(app, BOOKS.refactoring.title);
    await showReaderControls(app);
    await button(app, "Chat").click();
    await button(chat, "Add").click();
    await button(app, ACTION).click();
    await expect(ideas.getByRole("heading", { name: "What kind of book is this?" })).toBeVisible();
    await ideas.getByRole("button", { name: "Practical books" }).click();
    await ideas.getByRole("button", { name: STEPS }).click();
    await expect(field(chat)).toHaveValue(STEPS);
    await button(chat, "Send").click();
    await expect(chat.getByText("First, cover it with tests.")).toBeVisible();

    await button(chat, "Add").click();
    await button(app, ACTION).click();
    await expect(ideas.getByRole("heading", { name: "Practical books" })).toBeVisible();
    await button(ideas, "Other kinds of book").click();
    await expect(ideas.getByRole("button", { name: "Fiction" })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(ideas).toHaveCount(0);
    await expect(field(chat)).toHaveValue("");
  });

  test("it can stand beside the field, and goes with the plugin", async () => {
    let settings = await openSettingsPage(app, "Customize", "Chat message field");
    await button(settings.getByRole("list", { name: "Chat message field: behind the “+”" }), ACTION).focus();
    await app.keyboard.press("Enter");
    await app.getByRole("menuitem", { name: "Move to Chat message field" }).click();
    await closeSettings(app);
    await button(chat, ACTION).click();
    await expect(ideas.getByRole("heading", { name: "Practical books" })).toBeVisible();
    await app.keyboard.press("Escape");
    settings = await openSettings(app, "Plugins");
    await settings.getByRole("switch", { name: `Enable ${NAME}` }).click();
    await closeSettings(app);
    await expect(button(chat, ACTION)).toHaveCount(0);
  });

  test("sends the model nothing the tests did not script", () => {
    assert(
      model.unscripted.map((request) => systemText(request).slice(0, 120) || lastUserText(request).slice(0, 120)),
    ).toEqual([]);
  });
});
