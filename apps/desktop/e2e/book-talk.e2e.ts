import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, isCompanion } from "./ai";
import { type ChatRequest, FakeModel, lastUserText, systemText } from "./fake-model";
import { FakeWebdav } from "./fake-webdav";
import { launchReadAware } from "./readaware";
import { connectWebdav, installWebdav, PASSWORD, syncWebdav, USERNAME } from "./webdav";
import {
  BOOKS,
  backToShelf,
  bookPage,
  clickWords,
  closeReaderPanel,
  goToChapter3,
  openBook,
  openReaderPanel,
  showReaderControls,
} from "./ui";

/**
 * Talking about a book in all the places that show its one conversation: the
 * chat, a passage's note card and a thread of the notes panel. The model's
 * answers are held where a test needs something to happen meanwhile.
 */

const EPIGRAPH = "“If it stinks, change it.”";
const BYLINE = "Kent Beck and Martin Fowler";

const epigraph = (app: App) => bookPage(app).getByText(/^“If it stinks, change it\.”/);
const byline = (app: App) => bookPage(app).getByText("by Kent Beck and Martin Fowler");
const chatOf = (app: App) => app.getByRole("region", { name: "Chat" });
const cardOf = (app: App) => app.getByRole("group", { name: "Notes on this passage" });
const threadOf = (app: App) => app.getByRole("group", { name: "Conversation about this place" });
const says = (place: Locator, text: string) => place.getByRole("paragraph").filter({ hasText: text });

const asks = (question: string) => (request: ChatRequest) =>
  isCompanion(request) && lastUserText(request).includes(question);

/** An answer the test lets go of. */
function gate(): { opened: Promise<void>; open: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { opened: promise, open: resolve };
}

/** A book reopens with its chat as it was left: the header's toggle tells whether it is open. */
async function openChat(app: App): Promise<Locator> {
  const chat = chatOf(app);
  const field = chat.getByRole("textbox", { name: "Message" });
  await expect(async () => {
    if (await field.isVisible()) return;
    await showReaderControls(app);
    const toggle = app.getByRole("button", { name: "Chat", exact: true });
    if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
    await expect(field).toBeVisible({ timeout: 2_000 });
  }).toPass();
  return chat;
}

async function askIn(place: Locator, question: string): Promise<void> {
  await place.getByRole("textbox", { name: "Message" }).fill(question);
  await place.getByRole("button", { name: "Send" }).click();
}

/** Opens the note card of a passage nothing was said about yet. */
async function noteOn(app: App, paragraph: Locator, words: string): Promise<Locator> {
  await paragraph.selectText({ text: words });
  await app.getByRole("button", { name: "Add a note" }).click();
  await expect(cardOf(app)).toBeVisible();
  return cardOf(app);
}

/** Opens the note card of a passage that has notes or questions. */
async function cardOn(app: App, paragraph: Locator, words: string): Promise<Locator> {
  await clickWords(paragraph, words);
  await expect(cardOf(app)).toBeVisible();
  return cardOf(app);
}

async function talkIn(card: Locator, question: string): Promise<void> {
  await card.getByRole("textbox", { name: "Your note" }).fill(question);
  await card.getByRole("button", { name: "Talk it over" }).click();
}

async function closeCard(app: App): Promise<void> {
  await cardOf(app).getByRole("button", { name: "Done" }).click();
  await expect(cardOf(app)).toHaveCount(0);
}

describe("one conversation in the chat, the note cards and the notes panel", () => {
  let app: LaunchedApp;
  const model = FakeModel.start();
  answerBackgroundWork(model);

  beforeAll(async () => {
    app = await launchReadAware({
      library: [BOOKS.refactoring.file, BOOKS.berger.file],
      // The model refuses a turn, and another program holds the library while an answer is saved.
      errors: [/chat turn failed .*"code":"scripted"/, /ai_chat_commit: database is locked/],
    });
    await connectModel(app, model);
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    await openReaderPanel(app, "Table of contents");
    await closeReaderPanel(app, "Table of contents");
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
  });

  test("writes an answer in the card and the chat at once, and stops it from the card with what it said", async () => {
    const question = "Who is quoted here?";
    const held = gate();
    model.respond(
      asks(question),
      { text: "It is Grandma Beck who is quoted, and she goes on for a while." },
      {
        finishAfter: held.opened,
      },
    );
    const chat = await openChat(app);
    const card = await noteOn(app, epigraph(app), EPIGRAPH);
    await talkIn(card, question);
    const begun = "It is Grandma Beck who";
    await expect(says(card, begun)).toBeVisible();
    await expect(says(chat, begun)).toBeVisible();
    await expect(chat.getByRole("button", { name: "Stop generating" })).toBeVisible();

    await card.getByRole("button", { name: "Stop generating" }).click();
    await expect(card.getByRole("button", { name: "Talk it over" })).toBeVisible();
    await expect(chat.getByRole("button", { name: "Stop generating" })).toHaveCount(0);
    held.open();
    // What was said before the stop stays, in both; the rest never comes.
    await expect(says(card, begun)).toBeVisible();
    await expect(says(chat, begun)).toBeVisible();
    await expect(chat.getByText("for a while")).toHaveCount(0);
    await expect(chat.getByRole("alert")).toHaveCount(0);
    await closeCard(app);
  });

  test("a place waits while another is answered, and keeps what was written there", async () => {
    const elsewhere = "What is this chapter about?";
    const here = "And who raised her?";
    const held = gate();
    model.respond(asks(elsewhere), { text: "Code smells." }, { startAfter: held.opened });
    model.respond(asks(here), { text: "Her own mother, one supposes." });
    const chat = await openChat(app);
    await askIn(chat, elsewhere);
    await expect(chat.getByRole("button", { name: "Stop generating" })).toBeVisible();

    const card = await cardOn(app, epigraph(app), EPIGRAPH);
    const field = card.getByRole("textbox", { name: "Your note" });
    await field.fill(here);
    await expect(card.getByText("Still answering elsewhere in this book.")).toBeVisible();
    await expect(card.getByRole("button", { name: "Talk it over" })).toBeDisabled();
    await expect(card.getByText(elsewhere)).toHaveCount(0);

    held.open();
    await expect(says(chat, "Code smells.")).toBeVisible();
    await expect(card.getByText("Still answering elsewhere in this book.")).toHaveCount(0);
    await expect(field).toHaveValue(here);
    await card.getByRole("button", { name: "Talk it over" }).click();
    await expect(says(card, "Her own mother, one supposes.")).toBeVisible();
    await expect(says(chat, "Her own mother, one supposes.")).toBeVisible();
    await closeCard(app);
  });

  test("keeps words that were not sent as a note, and does not keep the ones that were", async () => {
    const question = "Is it a proverb?";
    model.respond(asks(question), { text: "It reads like one." });
    let card = await cardOn(app, epigraph(app), EPIGRAPH);
    await talkIn(card, question);
    await expect(says(card, "It reads like one.")).toBeVisible();
    await card.getByRole("textbox", { name: "Your note" }).fill("A line to remember.");
    await closeCard(app);

    card = await cardOn(app, epigraph(app), EPIGRAPH);
    await expect(card.getByText("A line to remember.")).toHaveCount(1);
    await expect(card.getByRole("button", { name: "Delete note" })).toHaveCount(1);
    await expect(card.getByText(question)).toHaveCount(1);
    await expect(card.getByRole("textbox", { name: "Your note" })).toHaveValue("");
    await expect(chatOf(app).getByText("A line to remember.")).toHaveCount(0);
    await card.getByRole("button", { name: "Delete note" }).click();
    await expect(card.getByText("A line to remember.")).toHaveCount(0);
    await closeCard(app);
  });

  test("says in the card that an answer failed, and answers there when asked again", async () => {
    const question = "Which edition says so?";
    model.respond(asks(question), { text: "The second one." });
    model.respond(asks(question), { error: { status: 500, message: "Internal server error" } }, { times: 1 });
    const chat = await openChat(app);
    const card = await cardOn(app, epigraph(app), EPIGRAPH);
    await talkIn(card, question);
    await expect(card.getByRole("alert")).toContainText("Generation failed");
    await expect(chat.getByRole("alert")).toContainText("Generation failed");
    await card.getByRole("alert").getByRole("button", { name: "Retry" }).click();
    for (const place of [card, chat]) {
      await expect(says(place, "The second one.")).toHaveCount(1);
      await expect(place.getByRole("alert")).toHaveCount(0);
      await expect(place.getByText(question)).toHaveCount(1);
    }
    await closeCard(app);
  });

  test("goes on answering while the card is closed and the reader is back on the shelf", async () => {
    const question = "What did she do for a living?";
    const answer = "Nobody wrote down what she did for a living, I am afraid.";
    const held = gate();
    model.respond(asks(question), { text: answer }, { finishAfter: held.opened });
    let card = await cardOn(app, epigraph(app), EPIGRAPH);
    await talkIn(card, question);
    await expect(says(card, "Nobody wrote down")).toBeVisible();
    await closeCard(app);
    await backToShelf(app);
    await openBook(app, BOOKS.refactoring.title);

    // The book opened again shows the answer where it has got to, and then the rest.
    card = await cardOn(app, epigraph(app), EPIGRAPH);
    await expect(says(card, "Nobody wrote down")).toBeVisible();
    await expect(card.getByRole("button", { name: "Stop generating" })).toBeVisible();
    held.open();
    await expect(says(card, answer)).toHaveCount(1);
    await expect(card.getByRole("button", { name: "Talk it over" })).toBeVisible();
    await expect(card.getByText(question)).toHaveCount(1);
    await closeCard(app);
  });

  test("keeps an answer in its own book when the reader opens another and talks there", async () => {
    const first = "Name one smell.";
    const second = "What is a good question?";
    const held = gate();
    model.respond(asks(first), { text: "Mysterious name." }, { startAfter: held.opened });
    model.respond(asks(second), { text: "One that opens things up." });
    await askIn(await openChat(app), first);
    await expect(chatOf(app).getByRole("button", { name: "Stop generating" })).toBeVisible();
    await backToShelf(app);

    await openBook(app, BOOKS.berger.title);
    const chat = await openChat(app);
    await expect(chat.getByText(first)).toHaveCount(0);
    await askIn(chat, second);
    await expect(says(chat, "One that opens things up.")).toBeVisible();
    held.open();
    await backToShelf(app);

    await openBook(app, BOOKS.refactoring.title);
    await openChat(app);
    await expect(says(chat, "Mysterious name.")).toHaveCount(1);
    await expect(chat.getByText(second)).toHaveCount(0);
  });

  test("follows in an open thread what the chat regenerates and edits, and answers to words of a reply there", async () => {
    const question = "Who wrote this chapter?";
    const edited = "Who wrote this chapter with whom?";
    model.respond(asks(question), { text: "Beck, mostly." });
    model.respond(asks(question), { text: "Two people did." }, { times: 1 });
    model.respond(asks(edited), { text: "Kent Beck with Martin Fowler." });
    const chat = await openChat(app);
    const card = await noteOn(app, byline(app), BYLINE);
    await talkIn(card, question);
    await expect(says(card, "Two people did.")).toBeVisible();
    await closeCard(app);

    const notes = await openReaderPanel(app, "Notes");
    await notes.getByRole("button", { name: /Who wrote this chapter\?/ }).click();
    const thread = threadOf(app);
    await expect(says(thread, "Two people did.")).toBeVisible();
    await chat.getByRole("button", { name: "Regenerate response" }).click();
    await expect(says(thread, "Beck, mostly.")).toBeVisible();
    await expect(says(thread, "Two people did.")).toHaveCount(0);

    await chat.getByRole("button", { name: "Edit message" }).click();
    const editor = chat.getByRole("textbox", { name: "Edit your message" });
    await editor.fill(edited);
    await editor.press("Enter");
    await expect(says(thread, "Kent Beck with Martin Fowler.")).toBeVisible();
    await expect(thread.getByText(question)).toHaveCount(0);
    await expect(says(thread, "Beck, mostly.")).toHaveCount(0);

    // Words of the reply are answered to in the thread they are in.
    const reply = "Did they agree?";
    model.respond(asks(reply), { text: "On most of it." });
    await expect(chat.getByRole("button", { name: "Regenerate response" })).toBeVisible();
    await says(thread, "Kent Beck with Martin Fowler.").selectText({ text: "with Martin Fowler" });
    await thread.getByRole("button", { name: "Reply to this" }).click();
    await expect(thread.getByRole("button", { name: "Remove quote" })).toBeVisible();
    await askIn(thread, reply);
    await expect(says(thread, "On most of it.")).toBeVisible();
    await expect(says(chat, "On most of it.")).toBeVisible();
    const sent = lastUserText(model.requests.filter(asks(reply)).at(-1) as ChatRequest);
    assert(sent).toContain("> with Martin Fowler");
    assert(sent).toContain(BYLINE);
    await expect(thread.getByRole("button", { name: "Remove quote" })).toHaveCount(0);

    // The passage at the head of the thread leads to its page.
    await app.keyboard.press("Escape");
    const slider = app.getByRole("slider", { name: "Reading position" });
    await showReaderControls(app);
    await slider.press("End");
    await expect(byline(app)).not.toBeInViewport();
    await openReaderPanel(app, "Notes");
    await thread.getByRole("button", { name: BYLINE }).click();
    await expect(byline(app)).toBeInViewport();
  });

  test("shows a mark made, recolored or taken back in one place in the others", async () => {
    const chat = chatOf(app);
    const thread = threadOf(app);
    const named = { hasText: "most of it" };
    await says(thread, "On most of it.").selectText({ text: "most of it" });
    await thread.getByRole("button", { name: "Highlight" }).click();
    await expect(thread.locator("mark").filter(named)).toBeVisible();
    await expect(chat.locator("mark").filter(named)).toHaveCount(1);
    await chat.locator("mark").filter(named).click();
    await chat.getByRole("button", { name: "Recolor green" }).click();
    await expect(thread.locator('mark[data-color="green"]').filter(named)).toHaveCount(1);

    // The panel lies over the passage: closed, the thread stays open in it.
    await closeReaderPanel(app, "Notes");
    const card = await cardOn(app, byline(app), BYLINE);
    await expect(card.locator('mark[data-color="green"]').filter(named)).toHaveCount(1);
    await card.locator("mark").filter(named).click();
    await card.getByRole("button", { name: "Remove", exact: true }).click();
    for (const place of [card, chat]) await expect(place.locator("mark").filter(named)).toHaveCount(0);
    await closeCard(app);
    await openReaderPanel(app, "Notes");
    await expect(says(thread, "On most of it.")).toBeVisible();
    await expect(thread.locator("mark")).toHaveCount(0);
  });

  test("a mark on an answer is deleted where the book's notes are listed", async () => {
    const chat = chatOf(app);
    const thread = threadOf(app);
    await says(thread, "On most of it.").selectText({ text: "most of it" });
    await thread.getByRole("button", { name: "Highlight" }).click();
    // The selection grew to the whole sentence, as one in a book does.
    await expect(chat.locator("mark").filter({ hasText: "On most of it." })).toHaveCount(1);
    await thread.getByRole("button", { name: "All notes" }).click();
    const notes = app.getByRole("region", { name: "Notes" });
    const row = notes.getByRole("button", { name: /^On most of it\. Did they agree/ });
    await expect(row).toBeVisible();
    await notes.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(row).toHaveCount(0);
    await expect(chat.locator("mark")).toHaveCount(0);

    await notes.getByRole("button", { name: /Who wrote this chapter with whom\?/ }).click();
    await expect(says(thread, "On most of it.")).toBeVisible();
    await expect(thread.locator("mark")).toHaveCount(0);
  });

  test("deletes a place's questions while another is answered, and the answer still comes", async () => {
    const question = "How many smells are there?";
    const held = gate();
    model.respond(
      asks(question),
      { text: "More than twenty of them, all told, in this edition." },
      {
        finishAfter: held.opened,
      },
    );
    const chat = chatOf(app);
    const thread = threadOf(app);
    await askIn(chat, question);
    await expect(says(chat, "More than twenty")).toBeVisible();

    // Both of the byline's questions go at once, though the answer is still being written.
    await expect(thread.getByRole("button", { name: "Delete question" })).toHaveCount(2);
    await thread.getByRole("button", { name: "Delete question" }).nth(0).click();
    await expect(thread.getByRole("button", { name: "Delete question" })).toHaveCount(1);
    // One comes back in its place with Undo, in the thread and the chat, and goes again.
    const deleted = app.getByRole("status").filter({ hasText: "Question deleted" });
    await deleted.getByRole("button", { name: "Undo" }).click();
    await expect(thread.getByRole("button", { name: "Delete question" })).toHaveCount(2);
    await expect(says(chat, "Kent Beck with Martin Fowler.")).toBeVisible();
    await expect(chat.getByRole("button", { name: "Stop generating" })).toBeVisible();
    await thread.getByRole("button", { name: "Delete question" }).nth(0).click();
    await expect(thread.getByRole("button", { name: "Delete question" })).toHaveCount(1);
    await thread.getByRole("button", { name: "Delete question" }).nth(0).click();
    // With nothing left of it, the thread gives way to the notes.
    await expect(thread).toHaveCount(0);
    await expect(chat.getByText("Did they agree?")).toHaveCount(0);
    await expect(says(chat, "Kent Beck with Martin Fowler.")).toHaveCount(0);
    await expect(chat.getByRole("button", { name: "Stop generating" })).toBeVisible();

    held.open();
    await expect(says(chat, "in this edition.")).toBeVisible();
    await expect(chat.getByRole("button", { name: "Stop generating" })).toHaveCount(0);
    await expect(chat.getByText("Did they agree?")).toHaveCount(0);
    // Nothing is left on the passage: pressing it opens no card.
    await closeReaderPanel(app, "Notes");
    await clickWords(byline(app), BYLINE);
    await Bun.sleep(400);
    await expect(cardOf(app)).toHaveCount(0);
  });

  test("shows an answer the library could not take as not saved, wherever it is shown, and saves it when asked", async () => {
    const question = "What does a smell cost?";
    const answer = "Time, mostly, and the patience of whoever comes next.";
    const held = gate();
    model.respond(asks(question), { text: answer }, { finishAfter: held.opened });
    const chat = await openChat(app);
    const card = await cardOn(app, epigraph(app), EPIGRAPH);
    await talkIn(card, question);
    await expect(says(card, "Time, mostly")).toBeVisible();

    // Another program holds the library's database for longer than the app waits for it.
    const library = new Database(join(app.profile.dataDir, "read-aware.db"));
    try {
      library.run("BEGIN IMMEDIATE");
      held.open();
      for (const place of [card, chat]) {
        await expect(place.getByRole("alert")).toContainText("Not saved yet", { timeout: 20_000 });
        await expect(place.getByRole("alert")).toBeInViewport();
        await expect(says(place, answer)).toHaveCount(1);
      }
      library.run("ROLLBACK");
    } finally {
      library.close();
    }
    await card.getByRole("alert").getByRole("button", { name: "Try again" }).click();
    for (const place of [card, chat]) {
      await expect(place.getByRole("alert")).toHaveCount(0);
      await expect(says(place, answer)).toHaveCount(1);
    }
    await closeCard(app);
    await backToShelf(app);
    await openBook(app, BOOKS.refactoring.title);
    await expect(says(await openChat(app), answer)).toHaveCount(1);
  });

  test("a question left unanswered when the app quits is there afterwards, and is answered when asked again", async () => {
    const question = "Is there a list of them?";
    const held = gate();
    model.respond(asks(question), { text: "At the back of the book." });
    model.respond(asks(question), { text: "Too late." }, { times: 1, startAfter: held.opened });
    const card = await cardOn(app, epigraph(app), EPIGRAPH);
    const before = await card.getByRole("button", { name: "Delete question" }).count();
    await talkIn(card, question);
    await expect(card.getByText(question)).toBeVisible();
    await expect(async () => {
      assert(model.requests.some(asks(question))).toBe(true);
    }).toPass();

    app = await app.restart();
    held.open();
    await openBook(app, BOOKS.refactoring.title);
    const again = await cardOn(app, epigraph(app), EPIGRAPH);
    await expect(again.getByRole("button", { name: "Delete question" })).toHaveCount(before + 1);
    await expect(again.getByText(question)).toHaveCount(1);
    await expect(again.getByRole("button", { name: "Stop generating" })).toHaveCount(0);
    await again.getByRole("button", { name: "Retry" }).click();
    await expect(says(again, "At the back of the book.")).toBeVisible();
    await expect(again.getByText(question)).toHaveCount(1);
    await expect(again.getByRole("button", { name: "Retry" })).toHaveCount(0);
    await closeCard(app);
  });

  test("sends the model nothing the tests did not script", () => {
    assert(
      model.unscripted.map((request) => systemText(request).slice(0, 120) || lastUserText(request).slice(0, 120)),
    ).toEqual([]);
  });
});

describe("talking about a passage with no AI connected", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(() => app?.close());

  test("leads from the card to where one is connected, and keeps what was written", async () => {
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    const card = await noteOn(app, epigraph(app), EPIGRAPH);
    await talkIn(card, "Who said this?");
    await expect(app.getByText("AI isn’t set up yet")).toBeVisible();
    await expect(app.getByRole("button", { name: "Open settings" })).toBeVisible();
    // Nothing was sent: the words are still the reader's, as a note.
    if ((await cardOf(app).count()) > 0) await closeCard(app);
    const again = await cardOn(app, epigraph(app), EPIGRAPH);
    await expect(again.getByText("Who said this?")).toHaveCount(1);
    await expect(again.getByRole("button", { name: "Delete note" })).toHaveCount(1);
  });
});

describe("a book's conversation on two devices", () => {
  let first: LaunchedApp;
  let second: LaunchedApp;
  const dav = FakeWebdav.start(USERNAME, PASSWORD);
  const model = FakeModel.start();
  answerBackgroundWork(model);
  const devices = () => [first, second];

  /** What the chat says, top to bottom: `texts` in the order they stand in it. */
  const inOrder = async (chat: Locator, texts: string[]) => {
    const all = await chat.innerText();
    return texts.map((text) => ({ text, at: all.indexOf(text) })).sort((a, b) => a.at - b.at);
  };

  beforeAll(async () => {
    [first, second] = await Promise.all([launchReadAware({ library: [BOOKS.refactoring.file] }), launchReadAware()]);
    await Promise.all(
      devices().map(async (app) => {
        await connectModel(app, model);
        await installWebdav(app);
      }),
    );
    await connectWebdav(first, dav, "fresh");
    await connectWebdav(second, dav, "existing");
    await Promise.all(
      devices().map(async (app) => {
        await openBook(app, BOOKS.refactoring.title);
        await goToChapter3(app);
        await openReaderPanel(app, "Table of contents");
        await closeReaderPanel(app, "Table of contents");
      }),
    );
  }, 180_000);
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
    await Promise.all([dav.stop(), model.stop()]);
  });

  test("what is said and marked on one is in the other's open card, chat and notes", async () => {
    const question = "Who is she?";
    model.respond(asks(question), { text: "The grandmother of Kent Beck." });
    await talkIn(await noteOn(first, epigraph(first), EPIGRAPH), question);
    await expect(says(cardOf(first), "The grandmother of Kent Beck.")).toBeVisible();
    await syncWebdav(first);

    const chat = await openChat(second);
    await syncWebdav(second);
    await expect(says(chat, "The grandmother of Kent Beck.")).toHaveCount(1);
    await says(chat, "The grandmother of Kent Beck.").selectText({ text: "grandmother" });
    await chat.getByRole("button", { name: "Highlight" }).click();
    await expect(chat.locator("mark").filter({ hasText: "grandmother" })).toBeVisible();
    await syncWebdav(second);

    // The first device's card is still open: the mark comes into it.
    await expect(cardOf(first)).toBeVisible();
    await syncWebdav(first);
    await expect(cardOf(first).locator("mark").filter({ hasText: "grandmother" })).toBeVisible();
    await closeCard(first);
  });

  test("questions asked on both before they sync keep their own answers", async () => {
    const asked = [
      { app: first, question: "First of all, why smells?", answer: "Because babies." },
      { app: second, question: "Secondly, which is the worst?", answer: "Duplicated code." },
    ];
    for (const { app, question, answer } of asked) {
      model.respond(asks(question), { text: answer });
      await askIn(await openChat(app), question);
      await expect(says(chatOf(app), answer)).toBeVisible();
    }
    await syncWebdav(first);
    await syncWebdav(second);
    await syncWebdav(first);
    const orders: string[][] = [];
    for (const app of devices()) {
      for (const { answer } of asked) await expect(says(chatOf(app), answer)).toHaveCount(1);
      const order = await inOrder(
        chatOf(app),
        asked.flatMap(({ question, answer }) => [question, answer]),
      );
      orders.push(order.map(({ text }) => text));
      for (const { question, answer } of asked)
        assert(orders.at(-1)!.indexOf(answer)).toBe(orders.at(-1)!.indexOf(question) + 1);
    }
    assert(orders[0]).toEqual(orders[1]!);
  });

  test("what the other device says and deletes arrives while an answer is written, and none of it is undone", async () => {
    const mine = "How do I find them?";
    const theirs = "Do they always matter?";
    const held = gate();
    model.respond(asks(mine), { text: "By reading the code out loud, slowly." }, { finishAfter: held.opened });
    model.respond(asks(theirs), { text: "Not always." });
    const chat = await openChat(first);
    await askIn(chat, mine);
    await expect(says(chat, "By reading the code")).toBeVisible();

    // The second device asks, and deletes the passage's question, meanwhile.
    const other = await openChat(second);
    await askIn(other, theirs);
    await expect(says(other, "Not always.")).toBeVisible();
    const card = await cardOn(second, epigraph(second), EPIGRAPH);
    await card.getByRole("button", { name: "Delete question" }).click();
    await expect(other.getByText("Who is she?")).toHaveCount(0);
    await closeCard(second);
    await syncWebdav(second);
    await syncWebdav(first);
    await expect(chat.getByRole("button", { name: "Stop generating" })).toBeVisible();
    held.open();
    await expect(says(chat, "slowly.")).toBeVisible();
    await expect(chat.getByText("Who is she?")).toHaveCount(0);
    await expect(says(chat, "Not always.")).toHaveCount(1);

    await syncWebdav(first);
    await syncWebdav(second);
    for (const app of devices()) {
      await expect(says(chatOf(app), "slowly.")).toHaveCount(1);
      await expect(says(chatOf(app), "Not always.")).toHaveCount(1);
      await expect(says(chatOf(app), "Because babies.")).toHaveCount(1);
      await expect(chatOf(app).getByText("Who is she?")).toHaveCount(0);
      await expect(chatOf(app).getByText("The grandmother of Kent Beck.")).toHaveCount(0);
    }
  });

  test("a question deleted on the other device while it is answered again leaves no answer behind", async () => {
    const question = "Last one: where to start?";
    const held = gate();
    model.respond(
      asks(question),
      { text: "Anywhere it hurts, and only there at first." },
      { finishAfter: held.opened },
    );
    model.respond(asks(question), { text: "With names." }, { times: 1 });
    const chat = chatOf(first);
    await talkIn(await noteOn(first, byline(first), BYLINE), question);
    await expect(says(chat, "With names.")).toBeVisible();
    await closeCard(first);
    await syncWebdav(first);
    await syncWebdav(second);

    await chat.getByRole("button", { name: "Regenerate response" }).click();
    await expect(says(chat, "Anywhere it hurts")).toBeVisible();
    const card = await cardOn(second, byline(second), BYLINE);
    await card.getByRole("button", { name: "Delete question" }).click();
    await expect(chatOf(second).getByText(question)).toHaveCount(0);
    await closeCard(second);
    await syncWebdav(second);
    await syncWebdav(first);
    held.open();
    await expect(chat.getByRole("button", { name: "Stop generating" })).toHaveCount(0);
    await syncWebdav(first);
    await syncWebdav(second);
    for (const app of devices()) {
      await expect(chatOf(app).getByText(question)).toHaveCount(0);
      await expect(chatOf(app).getByText("Anywhere it hurts")).toHaveCount(0);
      await expect(says(chatOf(app), "Not always.")).toHaveCount(1);
    }
  });
});
