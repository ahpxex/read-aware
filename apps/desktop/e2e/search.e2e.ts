/** The app's search finds everything: what the books say, notes, bookmarks, conversations and settings, and opens each where it is. */
import { afterAll, beforeAll, describe } from "bun:test";
import { expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, isCompanion, isLibrarian } from "./ai";
import { type ChatRequest, FakeModel, lastUserText } from "./fake-model";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  bookPage,
  CHAPTER_1,
  CHAPTER_1_HEADING,
  DILEMMA,
  goTo,
  goToChapter3,
  highlight,
  leaveReader,
  openBook,
  openReaderPanel,
  showReaderControls,
  textStored,
} from "./ui";

const LONG = Array.from({ length: 40 }, (_, index) => `Paragraph ${index + 1} of an answer that fills the page.`).join(
  "\n\n",
);
const asks = (who: (request: ChatRequest) => boolean, question: string) => (request: ChatRequest) =>
  who(request) && lastUserText(request).includes(question);

describe("search", () => {
  let app: LaunchedApp;
  let main: Locator;
  let chat: Locator;
  const model = FakeModel.start();
  answerBackgroundWork(model);

  /** Types into the app's search, opened from the page's header. */
  const searchFor = async (words: string) => {
    await app.getByRole("button", { name: "Search", exact: true }).click();
    const palette = app.getByRole("dialog", { name: "Search everything…" });
    await palette.getByRole("combobox").fill(words);
    return palette;
  };
  /** Waits until the book is open at the passage, and the shelf it was opened from is gone. */
  const expectOpenAtDilemma = async () => {
    await expect(bookPage(app).getByText(DILEMMA)).toBeInViewport({ timeout: 20_000 });
    await expect(app.getByRole("navigation", { name: "Primary navigation" })).toHaveCount(0);
  };
  /** Asks in a conversation and waits for the answer. */
  const ask = async (place: Locator, question: string, answerBegins: string) => {
    await place.getByRole("textbox", { name: "Message" }).fill(question);
    await place.getByRole("button", { name: "Send" }).click();
    await expect(place.getByText(answerBegins).last()).toBeAttached();
    await expect(place.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  };

  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
    main = app.getByRole("main");
    chat = app.getByRole("region", { name: "Chat" });
    await connectModel(app, model);

    model.respond(asks(isLibrarian, "marmalade"), { text: "Keep the **marmalade** in a cool place." });
    model.respond(asks(isLibrarian, "at length"), { text: LONG });
    await goTo(app, "Agent");
    // The greeting of an empty conversation, whichever it is today: the conversation has loaded.
    await expect(main.getByRole("heading").first()).toBeVisible();
    await ask(main, "Where does marmalade go?", "in a cool place");
    await ask(main, "Now something at length", "Paragraph 40");

    model.respond(asks(isCompanion, "gooseberry"), { text: "No gooseberry grows in this book." });
    model.respond(asks(isCompanion, "at length"), { text: LONG });
    await highlight(app, DILEMMA, "the dilemma", "A walnut of a problem");
    await openBook(app, BOOKS.refactoring.title);
    await textStored(app, BOOKS.refactoring.title);
    await showReaderControls(app);
    await app.getByRole("button", { name: "Chat", exact: true }).click();
    await ask(chat, "Is there a gooseberry?", "No gooseberry grows");
    await ask(chat, "Now something at length", "Paragraph 40");
    await chat.getByRole("button", { name: "Close chat" }).click();
    // Somewhere else, so that what is opened later is opened, and not just still there.
    const contents = await openReaderPanel(app, "Table of contents");
    await contents.getByRole("button", { name: CHAPTER_1, exact: true }).click();
    await expect(bookPage(app).getByRole("heading", { name: CHAPTER_1_HEADING })).toBeInViewport();
    await leaveReader(app);
  }, 180_000);
  afterAll(async () => {
    await app?.close();
    await model.stop();
  });

  test("finds what a book says, and opens it at those words", async () => {
    // Typed in capitals: the book is not.
    const palette = await searchFor("COMES THE DILEMMA");
    const inBooks = palette.getByRole("group", { name: "In the books" });
    const place = inBooks.getByRole("option", { name: /comes the dilemma.*Bad Smells in Code/ });
    await expect(place).toBeVisible();
    await place.click();
    await expect(palette).toHaveCount(0);
    await expectOpenAtDilemma();
    await leaveReader(app);
  });

  test("finds a note beside the book it is in, and opens it there", async () => {
    const palette = await searchFor("walnut");
    const note = palette
      .getByRole("group", { name: "Highlights & notes" })
      .getByRole("option", { name: /^A walnut of a problem/ });
    await note.click();
    await expect(palette).toHaveCount(0);
    await expectOpenAtDilemma();
    await leaveReader(app);
  });

  test("finds what was said to the Agent, and opens the conversation at that message", async () => {
    const palette = await searchFor("marmalade");
    // The newest message that has the word, without its asterisks.
    await palette
      .getByRole("group", { name: "Chats" })
      .getByRole("option", { name: /^Keep the marmalade in a cool place/ })
      .click();
    await expect(palette).toHaveCount(0);
    await expect(main.getByText("in a cool place")).toBeInViewport();
    await expect(main.getByText("Paragraph 40 of an answer")).not.toBeInViewport();
    await goTo(app, "Library");
  });

  test("finds what was said about a book, and opens its chat beside the book", async () => {
    const palette = await searchFor("gooseberry");
    await palette
      .getByRole("group", { name: "Chats" })
      .getByRole("option", { name: new RegExp(`^No gooseberry grows.*${BOOKS.refactoring.title.slice(0, 11)}`) })
      .click();
    await expect(palette).toHaveCount(0);
    await expect(chat.getByText("No gooseberry grows in this book.")).toBeInViewport({ timeout: 20_000 });
    await expect(chat.getByText("Paragraph 40 of an answer")).not.toBeInViewport();
    await chat.getByRole("button", { name: "Close chat" }).click();
  });

  test("finds a bookmark by its name", async () => {
    await goToChapter3(app);
    await showReaderControls(app);
    await app.getByRole("button", { name: "Bookmark this page", exact: true }).click();
    const notes = await openReaderPanel(app, "Notes");
    await notes
      .getByRole("button", { name: /^Actions for “(?!the dilemma)/ })
      .last()
      .click();
    await app.getByRole("menuitem", { name: "Rename" }).click();
    const name = notes.getByRole("textbox", { name: "Bookmark name" });
    await name.fill("Back to the smells");
    await name.press("Enter");
    const contents = await openReaderPanel(app, "Table of contents");
    await contents.getByRole("button", { name: CHAPTER_1, exact: true }).click();
    await expect(bookPage(app).getByRole("heading", { name: CHAPTER_1_HEADING })).toBeInViewport();
    await leaveReader(app);

    const palette = await searchFor("to the smells");
    await palette
      .getByRole("group", { name: "Bookmarks" })
      .getByRole("option", { name: /^Back to the smells/ })
      .click();
    await expectOpenAtDilemma();
    await leaveReader(app);
  });

  test("finds a setting, the app's or a plugin's, and opens the page it is on", async () => {
    const settings = app.getByRole("dialog", { name: "Settings" });
    let palette = await searchFor("page color");
    await palette
      .getByRole("group", { name: "Settings" })
      .getByRole("option", { name: /^Page Color/ })
      .click();
    await expect(settings.getByRole("tab", { name: "Page", selected: true })).toBeVisible();
    await expect(settings.getByText("Page Color", { exact: true })).toBeInViewport();
    await app.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);

    // Reading is the page left last: another of its tabs is opened all the same.
    palette = await searchFor("tap to turn");
    await palette.getByRole("option", { name: /^Tap to Turn/ }).click();
    await expect(settings.getByRole("tab", { name: "Controls", selected: true })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);

    palette = await searchFor("right away");
    await palette.getByRole("option", { name: /^Show right away when I select.*Dictionary/ }).click();
    await expect(settings.getByRole("switch", { name: "Show right away when I select" })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
  });
});
