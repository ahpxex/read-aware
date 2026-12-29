/** The reader's saved questions: kept from a chat, asked again from a message field and from the words selected in a book, and written in the settings. */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, isCompanion, isLibrarian } from "./ai";
import { dropOn, pickUp } from "./drag";
import { type ChatRequest, FakeModel, lastUserText, systemText } from "./fake-model";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  closeSettings,
  DILEMMA,
  goTo,
  goToChapter3,
  leaveReader,
  openBook,
  openSettingsPage,
  selectPassage,
  showReaderControls,
} from "./ui";

const SHORT = "Say this again in one line.";
const KEPT = "What would the author say about this today?";
const PLAIN = "Say this again in plain words.";
const asks = (who: (request: ChatRequest) => boolean, question: string) => (request: ChatRequest) =>
  who(request) && lastUserText(request).includes(question);

describe("saved questions", () => {
  let app: LaunchedApp;
  let main: Locator;
  let chat: Locator;
  const model = FakeModel.start();
  answerBackgroundWork(model);
  /** The message field on the Agent page or in a book's chat, with what can be added to it. */
  const field = (place: Locator) => place.getByRole("textbox", { name: "Message" });
  const button = (place: Locator | LaunchedApp, name: string) => place.getByRole("button", { name, exact: true });

  const locate = () => {
    main = app.getByRole("main");
    chat = app.getByRole("region", { name: "Chat" });
  };

  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
    locate();
    await connectModel(app, model);
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
  });

  test("a question just asked is kept at one press, and named there", async () => {
    model.respond(asks(isLibrarian, KEPT), { text: "He would shrug." });
    await goTo(app, "Agent");
    // Before there is one, the menu already says where they are written.
    await button(main, "Add").click();
    await expect(button(main, "Attach image")).toBeVisible();
    await expect(button(main, "Saved questions…")).toBeVisible();
    await app.keyboard.press("Escape");
    await field(main).fill(KEPT);
    await field(main).press("Enter");
    await expect(main.getByText("He would shrug.")).toBeVisible();

    await button(main, "Keep for later").click();
    await expect(main.getByText("Kept in saved questions")).toBeVisible();
    await button(main, "Rename").click();
    await main.getByRole("textbox", { name: "Name" }).fill("Today");
    await button(main, "Done").click();
    await expect(main.getByText("Kept in saved questions")).toBeVisible();
    await expect(button(main, "Add")).toBeVisible();
  });

  test("another is written in the settings, which the menu of the message field leads to", async () => {
    await button(main, "Add").click();
    await expect(button(app, "Today")).toBeVisible();
    await button(app, "Saved questions…").click();
    const settings = app.getByRole("dialog", { name: "Settings" });
    await expect(settings.getByRole("heading", { name: "Saved questions", level: 1 })).toBeAttached();
    await button(settings, "Add a question").click();
    await settings.getByRole("textbox", { name: "Question" }).fill(PLAIN);
    await button(settings, "Save").click();
    await expect(settings.getByRole("button", { name: PLAIN })).toBeVisible();
    await closeSettings(app);
  });

  test("in a book's chat it is asked about the passage there, and what is being typed stays", async () => {
    model.respond(asks(isCompanion, PLAIN), { text: "Clean up when it hurts." });
    await goTo(app, "Library");
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    await selectPassage(app, DILEMMA, "the dilemma");
    await app.getByRole("button", { name: "Talk this over" }).click();
    await field(chat).fill("Half a thought");
    await button(chat, "Add").click();
    await button(chat, PLAIN).click();
    await expect(chat.getByText("Clean up when it hurts.")).toBeVisible();
    assert(lastUserText(model.requests.filter(asks(isCompanion, PLAIN)).at(-1) as ChatRequest)).toContain(
      "the dilemma",
    );
    await expect(field(chat)).toHaveValue("Half a thought");
    await field(chat).fill("");
    await button(chat, "Close chat").click();
  });

  test("from the menu over the words selected, it is asked about them", async () => {
    model.respond(asks(isCompanion, KEPT), { text: "He would add tests first." });
    // The page was laid out again as the chat closed beside it.
    await goToChapter3(app);
    await selectPassage(app, DILEMMA, "an instance variable");
    await app.getByRole("toolbar", { name: "Actions for the selection" }).getByRole("button", { name: "More" }).click();
    await button(app, "Today").click();
    await expect(chat.getByText("He would add tests first.")).toBeVisible();
    assert(lastUserText(model.requests.filter(asks(isCompanion, KEPT)).at(-1) as ChatRequest)).toContain(
      "an instance variable",
    );
  });

  test("a question moved beside the field is a button there, in this chat only", async () => {
    const settings = await openSettingsPage(app, "Customize", "Chat message field");
    const tucked = settings.getByRole("list", { name: "Chat message field: behind the “+”" });
    await button(tucked, "Today").focus();
    await app.keyboard.press("Enter");
    await app.getByRole("menuitem", { name: "Move to Chat message field" }).click();
    await closeSettings(app);
    await expect(button(chat, "Today")).toBeVisible();
    await button(chat, "Today").click();
    await expect(chat.getByText("He would add tests first.")).toHaveCount(2);
    await leaveReader(app);
    await goTo(app, "Agent");
    await expect(button(main, "Add")).toBeVisible();
    await expect(button(main, "Today")).toHaveCount(0);
  });

  test("the mouse drags one beside the field of the Agent page, and both arrangements are there after a restart", async () => {
    const settings = await openSettingsPage(app, "Customize", "Agent message field");
    const beside = settings.getByRole("list", { name: "Agent message field", exact: true });
    const question = button(settings.getByRole("list", { name: "Agent message field: behind the “+”" }), PLAIN);
    await pickUp(question);
    await dropOn(beside, question);
    await expect(button(beside, PLAIN)).toBeVisible();
    await expect(question).toHaveCount(0);
    await closeSettings(app);
    await expect(button(main, PLAIN)).toBeVisible();

    app = await app.restart();
    locate();
    await goTo(app, "Agent");
    await expect(button(main, PLAIN)).toBeVisible();
    await button(main, "Add").click();
    await expect(button(app, "Today")).toBeVisible();
    await app.keyboard.press("Escape");
    await goTo(app, "Library");
    // The chat the book was left with comes with the reader's controls.
    await openBook(app, BOOKS.refactoring.title);
    await showReaderControls(app);
    await expect(button(chat, "Today")).toBeVisible();
    await expect(button(chat, PLAIN)).toHaveCount(0);
    await button(chat, "Close chat").click();
  });

  test("one changed in the settings is asked by its new words wherever it stands, from the command palette too", async () => {
    const settings = await openSettingsPage(app, "AI", "Saved questions");
    await settings.getByRole("button", { name: "Today" }).click();
    await settings.getByRole("textbox", { name: "Question" }).fill(SHORT);
    await settings.getByRole("textbox", { name: "Name" }).fill("One line");
    await button(settings, "Save").click();
    await expect(settings.getByRole("button", { name: "One line" })).toBeVisible();
    await closeSettings(app);

    model.respond(asks(isCompanion, SHORT), { text: "Design and code grow together." });
    await goToChapter3(app);
    await selectPassage(app, DILEMMA, "the dilemma");
    await app.keyboard.press("ControlOrMeta+K");
    const palette = app.getByRole("dialog", { name: "Search books, collections, commands…" });
    await palette.getByRole("combobox").fill("one line");
    await palette.getByRole("option", { name: "One line" }).click();
    await expect(chat.getByText("Design and code grow together.")).toBeVisible();
    assert(lastUserText(model.requests.filter(asks(isCompanion, SHORT)).at(-1) as ChatRequest)).toContain(
      "the dilemma",
    );
    await expect(button(chat, "One line")).toBeVisible();
    await expect(button(chat, "Today")).toHaveCount(0);
  });

  test("one deleted is gone from everywhere it stood, and what was asked with it stays", async () => {
    const settings = await openSettingsPage(app, "AI", "Saved questions");
    await settings.getByRole("button", { name: "One line" }).click();
    await button(settings, "Delete").click();
    await button(settings.getByRole("group", { name: "Delete" }), "Delete").click();
    await expect(settings.getByRole("button", { name: "One line" })).toHaveCount(0);
    await expect(settings.getByRole("button", { name: PLAIN })).toBeVisible();
    await closeSettings(app);

    await expect(button(chat, "One line")).toHaveCount(0);
    await button(chat, "Add").click();
    await expect(button(app, "Saved questions…")).toBeVisible();
    await expect(button(app, "One line")).toHaveCount(0);
    await app.keyboard.press("Escape");
    await expect(chat.getByText(SHORT)).toBeVisible();
    await expect(chat.getByText("Design and code grow together.")).toBeVisible();
  });

  test("sends the model nothing the tests did not script", () => {
    assert(
      model.unscripted.map((request) => systemText(request).slice(0, 120) || lastUserText(request).slice(0, 120)),
    ).toEqual([]);
  });
});
