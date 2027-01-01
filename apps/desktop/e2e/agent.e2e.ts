import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import {
  answerBackgroundWork,
  CONNECTION_TEST_PROMPT,
  connectModel,
  isCompanion,
  isLibrarian,
  isMemoryExtraction,
  isTitleRequest,
  startNewConversation,
} from "./ai";
import {
  type ChatRequest,
  FAKE_MODEL_ID,
  FakeModel,
  hasToolResult,
  lastUserText,
  systemText,
  toolResult,
} from "./fake-model";
import { writeFormatBooks } from "./format-fixtures";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  backToShelf,
  bookPage,
  closeReaderPanel,
  goTo,
  goToChapter3,
  openBook,
  openReaderPanel,
  closeSettings,
  openSettingsPage,
  showReaderControls,
  clickWords,
  textStored,
} from "./ui";

/** The books a `list_books` result names. */
function listedBooks(request: ChatRequest): { id: string; title: string; author?: string }[] {
  const result = toolResult(request, "list_books");
  if (!result) throw new Error("The request carries no list_books result");
  return (JSON.parse(result) as { books: { id: string; title: string; author?: string }[] }).books;
}

/** A request of `agent` whose reader turn contains `question`. */
function turn(agent: (request: ChatRequest) => boolean, question: string): (request: ChatRequest) => boolean {
  return (request) => agent(request) && lastUserText(request).includes(question);
}

describe("the agent, with a model connected", () => {
  let app: LaunchedApp;
  const model = FakeModel.start();
  answerBackgroundWork(model);

  beforeAll(async () => {
    app = await launchReadAware({
      library: [BOOKS.refactoring.file, BOOKS.berger.file],
      // The model refuses a turn.
      errors: [/chat turn failed .*"code":"scripted"/],
    });
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
  });

  test("connects to an OpenAI-compatible service from the settings", async () => {
    await connectModel(app, model);
    const [check] = model.asked(CONNECTION_TEST_PROMPT);
    assert(check?.model).toBe(FAKE_MODEL_ID);
  });

  test("answers from the shelf through its tools, and names the conversation", async () => {
    const question = "Which of my books is by Martin Fowler?";
    const asks = turn(isLibrarian, question);
    model.respond((request) => asks(request) && !hasToolResult(request, "list_books"), {
      toolCalls: [{ name: "list_books", arguments: { search: "Fowler" } }],
    });
    model.respond(
      (request) => asks(request) && hasToolResult(request, "list_books"),
      (request) => ({ text: `That is “${listedBooks(request)[0]?.title}”.` }),
    );
    model.respond((request) => isTitleRequest(request) && lastUserText(request).includes(question), {
      text: "Books by Martin Fowler",
    });

    await goTo(app, "Agent");
    await app.getByRole("textbox", { name: "Message" }).fill(question);
    await app.getByRole("button", { name: "Send" }).click();
    await expect(app.getByRole("paragraph").filter({ hasText: `That is “${BOOKS.refactoring.title}”.` })).toBeVisible();
    await expect(app.getByRole("button", { name: "1 tool call" })).toBeVisible();

    // The answer came from the app's own shelf: the tool searched it and found only Fowler's book.
    const answered = model.requests.filter(asks).at(-1);
    assert(answered && listedBooks(answered).map((book) => book.title)).toEqual([BOOKS.refactoring.title]);

    await app.getByRole("button", { name: "Conversations" }).click();
    await expect(app.getByRole("option", { name: /Books by Martin Fowler/ })).toBeVisible();
    await app.keyboard.press("Escape");
  });

  test("opens a book when the agent decides to", async () => {
    const question = "Open the refactoring book for me.";
    const asks = turn(isLibrarian, question);
    model.respond((request) => asks(request) && !hasToolResult(request, "list_books"), {
      toolCalls: [{ name: "list_books", arguments: { search: "Refactoring" } }],
    });
    model.respond(
      (request) =>
        asks(request) && hasToolResult(request, "list_books") && !hasToolResult(request, "get_host_capabilities"),
      { toolCalls: [{ name: "get_host_capabilities", arguments: { groups: ["reader"] } }] },
    );
    model.respond(
      (request) =>
        asks(request) && hasToolResult(request, "get_host_capabilities") && !hasToolResult(request, "open_book"),
      (request) => ({ toolCalls: [{ name: "open_book", arguments: { bookId: listedBooks(request)[0]?.id } }] }),
    );
    // A real model takes seconds to answer after the tool; by then the reader
    // has replaced the Agent page, and the reader is back on the shelf.
    model.respond(
      (request) => asks(request) && hasToolResult(request, "open_book"),
      { text: "It is open." },
      {
        delayMs: 2_000,
      },
    );

    await startNewConversation(app);
    await app.getByRole("textbox", { name: "Message" }).fill(question);
    await app.getByRole("button", { name: "Send" }).click();
    await expect(app.getByRole("navigation", { name: "Primary navigation" })).toHaveCount(0, { timeout: 20_000 });
    await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 20_000 });
    await showReaderControls(app);
    await expect(app.getByRole("paragraph").filter({ hasText: BOOKS.refactoring.title })).toBeVisible();
    await backToShelf(app);
    // The turn went on without its page and its answer lands in the conversation.
    await goTo(app, "Agent");
    await expect(app.getByRole("paragraph").filter({ hasText: "It is open." })).toBeVisible();
  });

  test("searches the text of every book opened here, and says which it could not speak for", async () => {
    // The previous test opened one of the two books; its text is stored in the background.
    await textStored(app, BOOKS.refactoring.title);

    const question = "Which of my books talk about code smells?";
    const asks = turn(isLibrarian, question);
    model.respond((request) => asks(request) && !hasToolResult(request, "search_book_text"), {
      toolCalls: [{ name: "search_book_text", arguments: { queries: ["bad smells", "duplicated code"] } }],
    });
    model.respond((request) => asks(request) && hasToolResult(request, "search_book_text"), {
      text: "Fowler's does; the other one has not been opened here.",
    });
    await startNewConversation(app);
    await app.getByRole("textbox", { name: "Message" }).fill(question);
    await app.getByRole("button", { name: "Send" }).click();
    await expect(app.getByRole("paragraph").filter({ hasText: "the other one has not been opened" })).toBeVisible();

    const answered = model.requests.filter(asks).at(-1);
    const found = JSON.parse((answered && toolResult(answered, "search_book_text")) ?? "{}") as {
      hits: { bookTitle: string; snippet: string }[];
      coverage: { searchedBooks: number; withoutText: number };
    };
    assert(found.coverage).toMatchObject({ searchedBooks: 1, withoutText: 1 });
    assert(new Set(found.hits.map((hit) => hit.bookTitle))).toEqual(new Set([BOOKS.refactoring.title]));
    assert(found.hits[0]?.snippet.toLowerCase()).toMatch(/smell|duplicated/);
  });

  test("keeps a message typed right after New conversation in the new conversation", async () => {
    const question = "Which of my books is the shortest?";
    const before = "the other one has not been opened here.";
    model.respond(turn(isLibrarian, question), { text: "There is only the one." });

    await goTo(app, "Agent");
    await expect(app.getByRole("paragraph").filter({ hasText: before })).toBeVisible();
    // No pause for the switch: the reader types and sends at once.
    await app.getByRole("button", { name: "New conversation" }).click();
    await app.getByRole("textbox", { name: "Message" }).fill(question);
    await app.getByRole("button", { name: "Send" }).click();
    await expect(app.getByRole("paragraph").filter({ hasText: "There is only the one." })).toBeVisible();
    await expect(app.getByRole("paragraph").filter({ hasText: before })).toHaveCount(0);
    const request = model.requests.filter(turn(isLibrarian, question)).at(-1);
    assert(request?.messages.some((message) => message.text.includes("talk about code smells"))).toBe(false);
  });

  test("says a tool call failed, and why in its own words, instead of calling it done", async () => {
    const question = "What is the book with id no-such-book about?";
    const asks = turn(isLibrarian, question);
    model.respond((request) => asks(request) && !hasToolResult(request, "get_book_overview"), {
      toolCalls: [{ name: "get_book_overview", arguments: { bookId: "no-such-book" } }],
    });
    model.respond((request) => asks(request) && hasToolResult(request, "get_book_overview"), {
      text: "I could not find that book on your shelf.",
    });

    await goTo(app, "Agent");
    await startNewConversation(app);
    await app.getByRole("textbox", { name: "Message" }).fill(question);
    await app.getByRole("button", { name: "Send" }).click();
    const main = app.getByRole("main");
    await expect(main.getByRole("paragraph").filter({ hasText: "I could not find that book" })).toBeVisible();
    // The model saw the tool's own error; the reader sees the app's words for it.
    const answered = model.requests.filter(asks).at(-1);
    assert(answered && toolResult(answered, "get_book_overview")).toContain("no-such-book");

    await main.getByRole("button", { name: "1 tool call · 1 failed", exact: true }).click();
    await main.getByRole("button", { name: "Looking up the book · Failed" }).click();
    await expect(main.getByText("This book is no longer in the library.")).toBeVisible();
    await expect(main.getByText(/unknown book/i)).toHaveCount(0);
  });

  test("remembers what the reader said in a later conversation", async () => {
    const statement = "I read on the train, so I like short chapters.";
    const memory = "The reader reads on the train and prefers short chapters.";
    model.respond(turn(isLibrarian, statement), { text: "Noted: short chapters." });
    model.respond((request) => isMemoryExtraction(request) && lastUserText(request).includes(statement), {
      text: JSON.stringify({ new: [{ scope: "user", kind: "preference", content: memory }], reinforced: [] }),
    });
    const later = "What should I read tonight?";
    model.respond(turn(isLibrarian, later), { text: "Something with short chapters." });

    await goTo(app, "Agent");
    await startNewConversation(app);
    await app.getByRole("textbox", { name: "Message" }).fill(statement);
    await app.getByRole("button", { name: "Send" }).click();
    await expect(app.getByRole("paragraph").filter({ hasText: "Noted: short chapters." })).toBeVisible();
    // Extraction runs after the reply; wait until the app has stored what it extracted.
    await expect(async () => {
      const memories = await app.invoke<{ content: string }[]>("memories_list_all");
      assert(memories.map((row) => row.content)).toContain(memory);
    }).toPass();

    await startNewConversation(app);
    await app.getByRole("textbox", { name: "Message" }).fill(later);
    await app.getByRole("button", { name: "Send" }).click();
    await expect(app.getByRole("paragraph").filter({ hasText: "Something with short chapters." })).toBeVisible();
    const request = model.requests.filter(turn(isLibrarian, later)).at(-1);
    assert(request && systemText(request)).toContain(memory);
    // A new conversation: the earlier one's messages are not in it.
    assert(request?.messages.some((message) => message.text.includes(statement))).toBe(false);
  });

  test("keeps each conversation's unsent message for when the reader comes back to it", async () => {
    const message = app.getByRole("textbox", { name: "Message" });
    /** Open the conversation the Conversations palette finds for `search`, as the reader does. */
    const openThread = async (search: string, shows: string) => {
      await app.getByRole("button", { name: "Conversations" }).click();
      await app.getByRole("combobox", { name: "Search conversations" }).fill(search);
      // The list is read when the palette opens; Enter takes the match it shows.
      await expect(app.getByRole("option")).toHaveCount(1);
      await app.keyboard.press("Enter");
      await expect(app.getByRole("paragraph").filter({ hasText: shows })).toBeVisible();
    };
    // The previous test left tonight's conversation open.
    await expect(app.getByRole("paragraph").filter({ hasText: "Something with short chapters." })).toBeVisible();
    await message.fill("And for a long weekend?");

    await openThread("Fowler", `That is “${BOOKS.refactoring.title}”.`);
    await expect(message).toHaveValue("");
    await message.fill("Which of his books came first?");

    await openThread("tonight", "Something with short chapters.");
    await expect(message).toHaveValue("And for a long weekend?");
    await openThread("Fowler", `That is “${BOOKS.refactoring.title}”.`);
    await expect(message).toHaveValue("Which of his books came first?");
  });

  test("answers about a selected passage from the book's text", async () => {
    await goTo(app, "Library");
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);

    const passage = "“If it stinks, change it.”";
    const question = "Who said this?";
    const asks = turn(isCompanion, question);
    model.respond((request) => asks(request) && !hasToolResult(request, "read_chapter"), {
      toolCalls: [{ name: "read_chapter", arguments: { around: "selection" } }],
    });
    model.respond((request) => asks(request) && hasToolResult(request, "read_chapter"), {
      text: "Grandma Beck, on child-rearing.",
    });

    await bookPage(app)
      .getByText(/^“If it stinks, change it\.”/)
      .selectText({ text: passage });
    await app.getByRole("button", { name: "Talk this over" }).click();
    const chat = app.getByRole("region", { name: "Chat" });
    await expect(chat.getByText(passage)).toBeVisible();
    await chat.getByRole("textbox", { name: "Message" }).fill(question);
    await chat.getByRole("button", { name: "Send" }).click();
    await expect(chat.getByRole("paragraph").filter({ hasText: "Grandma Beck, on child-rearing." })).toBeVisible();
    await expect(chat.getByRole("button", { name: "1 tool call" })).toBeVisible();
    // The passage stays in the composer: what is asked next follows up on it.
    await expect(chat.getByRole("button", { name: "Remove passage" })).toBeVisible();

    const answered = model.requests.filter(asks).at(-1);
    assert(answered).toBeDefined();
    const reader = lastUserText(answered as ChatRequest);
    // The turn carries the passage and where the reader is; the tool read the book's text around it.
    assert(reader).toContain(passage);
    assert(reader).toContain('chapter_title: "Chapter 3 Bad Smells in Code"');
    assert(toolResult(answered as ChatRequest, "read_chapter")).toContain(
      "Grandma Beck, discussing child-rearing philosophy",
    );
  });

  test("follows up on the passage, keeps the questions in the passage's note card, and marks words of an answer", async () => {
    const passage = "“If it stinks, change it.”";
    const followUp = "Whose grandmother was she?";
    model.respond(turn(isCompanion, followUp), { text: "Kent Beck's grandmother." });
    const chat = app.getByRole("region", { name: "Chat" });
    await chat.getByRole("textbox", { name: "Message" }).fill(followUp);
    await chat.getByRole("button", { name: "Send" }).click();
    await expect(chat.getByRole("paragraph").filter({ hasText: "Kent Beck's grandmother." })).toBeVisible();
    // The follow-up carried the passage; the transcript quotes it once.
    assert(lastUserText(model.requests.filter(turn(isCompanion, followUp)).at(-1) as ChatRequest)).toContain(passage);
    await expect(chat.getByText(passage)).toHaveCount(2); // the first question's quote, and the composer's chip
    await chat.getByRole("button", { name: "Remove passage" }).click();
    await expect(chat.getByText(passage)).toHaveCount(1);

    // Words of an answer can be marked, in the chat only.
    // The follow-up is pinned to the top of the chat, which leaves the first
    // answer at its edge or past it, where no menu shows: bring it back first.
    const firstAnswer = chat.getByText("Grandma Beck, on child-rearing.");
    await firstAnswer.scrollIntoViewIfNeeded();
    await firstAnswer.selectText({ text: "child-rearing" });
    await chat.getByRole("button", { name: "Highlight" }).click();
    await expect(chat.locator("mark").filter({ hasText: "child-rearing" })).toBeVisible();

    // The passage asked about opens its note card: both questions, with their answers.
    await chat.getByRole("button", { name: "Close chat" }).click();
    await clickWords(bookPage(app).getByText(/^“If it stinks, change it\.”/), passage);
    const card = app.getByRole("group", { name: "Notes on this passage" });
    await expect(card.getByText("Who said this?")).toBeVisible();
    await expect(card.getByText("Grandma Beck, on child-rearing.")).toBeVisible();
    await expect(card.locator("mark").filter({ hasText: "child-rearing" })).toBeVisible();
    await expect(card.getByText(followUp)).toBeVisible();

    // Deleting a question there deletes it from the conversation.
    await card.getByRole("button", { name: "Delete question" }).nth(1).click();
    await expect(card.getByText(followUp)).toHaveCount(0);
    await expect(card.getByText("Who said this?")).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await showReaderControls(app);
    await app.getByRole("button", { name: "Chat" }).click();
    // Opening the chat puts the caret in it, which would take the words the next test selects.
    await expect(chat.getByRole("textbox", { name: "Message" })).toBeFocused();
    await expect(chat.getByText("Who said this?")).toBeVisible();
    await expect(chat.getByText(followUp)).toHaveCount(0);
    await expect(chat.getByText("Kent Beck's grandmother.")).toHaveCount(0);
  });

  test("answers to words of a reply in the thread of the passage that reply was about", async () => {
    const passage = "“If it stinks, change it.”";
    const question = "Which grandmother?";
    const asks = turn(isCompanion, question);
    model.respond(asks, { text: "Kent Beck's own." });
    const chat = app.getByRole("region", { name: "Chat" });
    const message = chat.getByRole("textbox", { name: "Message" });
    const reply = chat.getByRole("paragraph").filter({ hasText: "Grandma Beck, on child-rearing." });

    // A loose drag takes the whole words, as it does in the book. The words go
    // into the composer with the passage their reply was about, ready to type.
    await reply.selectText({ text: "randma Bec" });
    await chat.getByRole("button", { name: "Reply to this" }).click();
    await expect(chat.getByRole("button", { name: "Remove quote" })).toBeVisible();
    await expect(chat.getByRole("button", { name: "Remove passage" })).toBeVisible();
    await expect(message).toBeFocused();
    await message.fill(question);
    await chat.getByRole("button", { name: "Send" }).click();
    await expect(chat.getByRole("paragraph").filter({ hasText: "Kent Beck's own." })).toBeVisible();
    const asked = lastUserText(model.requests.filter(asks).at(-1) as ChatRequest);
    assert(asked).toContain(passage);
    assert(asked).toContain("> Grandma Beck\n");
    // The quote went with the message, which shows it; the passage stays.
    await expect(chat.getByRole("button", { name: "Remove quote" })).toHaveCount(0);
    await expect(chat.getByRole("button", { name: "Grandma Beck", exact: true })).toBeVisible();
    await chat.getByRole("button", { name: "Remove passage" }).click();

    // Marked words can be underlined instead, and take another color.
    const mark = chat.locator("mark").filter({ hasText: "child-rearing" });
    // The question just sent is pinned to the top, and the answer past it.
    await reply.scrollIntoViewIfNeeded();
    await reply.selectText({ text: "child-rearing" });
    await chat.getByRole("button", { name: "Underline" }).click();
    await expect(chat.locator('mark[data-style="underline"]').filter({ hasText: "child-rearing" })).toBeVisible();
    await mark.click();
    await chat.getByRole("button", { name: "Recolor green" }).click();
    await expect(chat.locator('mark[data-style="underline"][data-color="green"]')).toHaveCount(1);
    await expect(chat.locator("mark")).toHaveCount(1);

    // It joined the passage's note, under the words it answers to.
    await chat.getByRole("button", { name: "Close chat" }).click();
    await clickWords(bookPage(app).getByText(/^“If it stinks, change it\.”/), passage);
    const card = app.getByRole("group", { name: "Notes on this passage" });
    await expect(card.getByText(question)).toBeVisible();
    await expect(card.getByText("Grandma Beck", { exact: true })).toBeVisible();
    await card.getByRole("button", { name: "Delete question" }).nth(1).click();
    await expect(card.getByText(question)).toHaveCount(0);
    await app.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await showReaderControls(app);
    await app.getByRole("button", { name: "Chat" }).click();
    await expect(chat.getByText("Who said this?")).toBeVisible();
  });

  test("keeps the book's conversation with the book", async () => {
    const chat = app.getByRole("region", { name: "Chat" });
    await chat.getByRole("button", { name: "Close chat" }).click();
    await backToShelf(app);
    await openBook(app, BOOKS.refactoring.title);
    await showReaderControls(app);
    await app.getByRole("button", { name: "Chat" }).click();
    // Opening the chat puts the caret in it.
    await expect(chat.getByRole("textbox", { name: "Message" })).toBeFocused();
    await expect(chat.getByText("Who said this?")).toBeVisible();
    await expect(chat.getByRole("paragraph").filter({ hasText: "Grandma Beck, on child-rearing." })).toBeVisible();
    // The reader's mark on the answer is the conversation's, and stays with it.
    await expect(chat.locator("mark").filter({ hasText: "child-rearing" })).toBeVisible();
  });

  test("does not bring back a passage already asked about when the book is reopened", async () => {
    // The previous test reopened the book and opened its chat.
    const chat = app.getByRole("region", { name: "Chat" });
    await expect(chat.getByText("Who said this?")).toBeVisible();
    await expect(chat.getByRole("button", { name: "Remove passage" })).toHaveCount(0);
  });

  test("does not take the caret again when the reader's controls come back", async () => {
    // On a phone the caret raises the keyboard over the page; only opening the chat earns it.
    const chat = app.getByRole("region", { name: "Chat" });
    const message = chat.getByRole("textbox", { name: "Message" });
    await message.blur();
    await expect(message).not.toBeFocused();
    const back = app.getByRole("button", { name: "Back to shelf" });
    await showReaderControls(app);
    await app.keyboard.press(" ");
    await expect(back).toBeHidden();
    await app.keyboard.press(" ");
    await expect(back).toBeVisible();
    await expect(chat).toBeVisible();
    // The panel's focus request runs a frame after it appears; give it time to.
    await Bun.sleep(300);
    await expect(message).not.toBeFocused();
  });

  test("reports a failed answer and answers on retry", async () => {
    const question = "Summarize this chapter in one line.";
    const asks = turn(isCompanion, question);
    model.respond(asks, { text: "Code smells tell you when to refactor." });
    model.respond(asks, { error: { status: 500, message: "Internal server error" } }, { times: 1 });

    const chat = app.getByRole("region", { name: "Chat" });
    await chat.getByRole("textbox", { name: "Message" }).fill(question);
    await chat.getByRole("button", { name: "Send" }).click();
    const failure = chat.getByRole("alert");
    await expect(failure).toContainText("Generation failed");
    await failure.getByRole("button", { name: "Retry" }).click();
    await expect(
      chat.getByRole("paragraph").filter({ hasText: "Code smells tell you when to refactor." }),
    ).toBeVisible();
    await expect(failure).toHaveCount(0);
    await backToShelf(app);
  });

  test("lists the book's questions among its notes, and opens them where they were asked", async () => {
    // The book's chat closed, so that opening a chapter's questions is what opens it.
    await openBook(app, BOOKS.refactoring.title);
    const chat = app.getByRole("region", { name: "Chat" });
    if ((await chat.count()) > 0) await chat.getByRole("button", { name: "Close chat" }).click();
    await expect(chat).toHaveCount(0);
    await backToShelf(app);

    // Each place asked about is one note: its passage, first question and the start of the answer.
    await goTo(app, "Notes");
    const page = app.getByRole("region", { name: "All books" });
    const onPassage = page.getByRole("button", { name: /Who said this\?/ });
    await expect(onPassage).toContainText("If it stinks, change it.");
    await expect(onPassage).toContainText("Grandma Beck, on child-rearing.");
    const onChapter = page.getByRole("button", { name: /Summarize this chapter in one line\./ });
    await expect(onChapter).toContainText("Code smells tell you when to refactor.");

    // A chapter's questions open the chapter, with the conversation they were asked in beside it.
    await onChapter.click();
    await expect(bookPage(app).getByRole("heading", { name: /^Chapter 3\s*Bad Smells in Code$/ })).toBeInViewport();
    await expect(chat.getByText("Summarize this chapter in one line.")).toBeVisible();

    // The reader's notes list them too.
    await chat.getByRole("button", { name: "Close chat" }).click();
    const notes = await openReaderPanel(app, "Notes");
    await expect(notes.getByRole("button", { name: /Summarize this chapter in one line\./ })).toBeVisible();
    // The words marked in the answer are listed as well, over the same question.
    await expect(notes.getByRole("button", { name: /^child-rearing/ })).toContainText("Who said this?");
    await notes.getByRole("button", { name: /stinks, change it.*Who said this\?/ }).click();
    await expect(bookPage(app).getByText(/^“If it stinks, change it\.”/)).toBeInViewport();
  });

  test("talks on in a thread opened from the notes, and lists the marks on its answers", async () => {
    const goesOn = "Is she in the book?";
    const asks = turn(isCompanion, goesOn);
    model.respond(asks, { text: "Only in this epigraph." });
    await showReaderControls(app);
    const thread = app.getByRole("group", { name: "Conversation about this place" });
    await expect(thread.getByText("Grandma Beck, on child-rearing.")).toBeVisible();
    await expect(thread.getByText("Summarize this chapter in one line.")).toHaveCount(0);

    // What is said there goes on about the passage, and is answered there.
    await thread.getByRole("textbox", { name: "Message" }).fill(goesOn);
    await thread.getByRole("button", { name: "Send" }).click();
    const answer = thread.getByRole("paragraph").filter({ hasText: "Only in this epigraph." });
    await expect(answer).toBeVisible();
    assert(lastUserText(model.requests.filter(asks).at(-1) as ChatRequest)).toContain("“If it stinks, change it.”");

    // Words marked there are listed among the book's marks, and lead back to the thread.
    // Those of an answer can be once it is finished.
    await expect(thread.getByRole("button", { name: "Stop generating" })).toHaveCount(0);
    await answer.selectText({ text: "this epigraph" });
    await thread.getByRole("button", { name: "Highlight" }).click();
    await expect(thread.locator("mark").filter({ hasText: "this epigraph" })).toBeVisible();
    await thread.getByRole("button", { name: "All notes" }).click();
    await expect(thread).toHaveCount(0);
    const notes = app.getByRole("region", { name: "Notes" });
    const mark = notes.getByRole("button", { name: /^this epigraph/ });
    await mark.click();
    await expect(thread.locator("mark").filter({ hasText: "this epigraph" })).toBeInViewport();

    // A thread whose last question goes is no longer there to read; one that keeps some stays open.
    await thread.getByRole("button", { name: "Delete question" }).nth(1).click();
    await expect(thread.getByText(goesOn)).toHaveCount(0);
    await expect(thread.getByText("Who said this?")).toBeVisible();
    await thread.getByRole("button", { name: "All notes" }).click();
    // The mark went with the answer it was on.
    await expect(mark).toHaveCount(0);
    await showReaderControls(app);
    await closeReaderPanel(app, "Notes");
    await backToShelf(app);
  });

  test("talks a passage over in its note card: the answer and the marks on it are the chat's too", async () => {
    const passage = "“If it stinks, change it.”";
    const followUp = "Did Kent Beck coin the term?";
    const asks = turn(isCompanion, followUp);
    model.respond(asks, { text: "He and Fowler named it together." });

    // The book was last opened from the notes page; open it from the shelf this time.
    await goTo(app, "Library");
    await openBook(app, BOOKS.refactoring.title);
    const passageWords = bookPage(app).getByText(/^“If it stinks, change it\.”/);
    await clickWords(passageWords, passage);
    const card = app.getByRole("group", { name: "Notes on this passage" });
    await expect(card.getByText("Who said this?")).toBeVisible();

    // What is written in the card is answered in the card, and the field is free again.
    const field = card.getByRole("textbox", { name: "Your note" });
    await field.fill(followUp);
    await card.getByRole("button", { name: "Talk it over" }).click();
    const answer = card.getByRole("paragraph").filter({ hasText: "He and Fowler named it together." });
    await expect(answer).toBeVisible();
    await expect(field).toHaveValue("");
    assert(lastUserText(model.requests.filter(asks).at(-1) as ChatRequest)).toContain(passage);

    // Its words are marked there once it is finished, from the menu over them (the card's own buttons mark the passage).
    await expect(card.getByRole("button", { name: "Stop generating" })).toHaveCount(0);
    await answer.selectText({ text: "named it together" });
    await card
      .getByRole("toolbar", { name: "Actions for the selection" })
      .getByRole("button", { name: "Highlight" })
      .click();
    const named = { hasText: "named it together" };
    await expect(card.locator("mark").filter(named)).toBeVisible();

    // Closing the card keeps no note of what was talked over; the chat has the turn and the mark.
    await app.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await showReaderControls(app);
    await app.getByRole("button", { name: "Chat" }).click();
    const chat = app.getByRole("region", { name: "Chat" });
    await expect(chat.getByRole("textbox", { name: "Message" })).toBeFocused();
    await expect(chat.getByText(followUp)).toHaveCount(1);
    await expect(chat.locator("mark").filter(named)).toBeVisible();

    // A mark taken back in the chat is gone from the card.
    await chat.locator("mark").filter({ hasText: "child-rearing" }).click();
    await chat.getByRole("button", { name: "Remove", exact: true }).click();
    await chat.locator("mark").filter(named).click();
    await chat.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(chat.locator("mark")).toHaveCount(0);
    await chat.getByRole("button", { name: "Close chat" }).click();
    await clickWords(passageWords, passage);
    await expect(card.getByText(followUp)).toHaveCount(1);
    await expect(card.locator("mark")).toHaveCount(0);
    await app.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
  });

  test("starts a new note for a new passage, and deletes a note's questions from the notes list", async () => {
    const byline = "Kent Beck and Martin Fowler";
    const question = "Who are they?";
    model.respond(turn(isCompanion, question), { text: "The book's two authors." });
    const chat = app.getByRole("region", { name: "Chat" });

    // Another passage replaces the one the composer held: what is asked now is about it.
    await bookPage(app).getByText("by Kent Beck and Martin Fowler").selectText({ text: byline });
    await app.getByRole("button", { name: "Talk this over" }).click();
    await expect(chat.getByRole("button", { name: "Remove passage" })).toHaveCount(1);
    await chat.getByRole("textbox", { name: "Message" }).fill(question);
    await chat.getByRole("button", { name: "Send" }).click();
    await expect(chat.getByRole("paragraph").filter({ hasText: "The book's two authors." })).toBeVisible();

    await chat.getByRole("button", { name: "Close chat" }).click();
    const notes = await openReaderPanel(app, "Notes");
    await expect(notes.getByRole("button", { name: /Who said this\?/ })).toContainText("2 questions");
    const onByline = notes.getByRole("button", { name: /Who are they\?/ });
    await expect(onByline).toContainText(byline);

    // Deleting it there deletes its question and answer from the conversation.
    await onByline.hover();
    // The chapter lists the newest first: the byline's note leads, then the
    // first passage's (two questions), then the chapter's own single question.
    await notes.getByRole("button", { name: "Delete question" }).nth(0).click();
    await expect(onByline).toHaveCount(0);
    await expect(notes.getByRole("button", { name: /Who said this\?/ })).toBeVisible();
    await showReaderControls(app);
    await closeReaderPanel(app, "Notes");
    await app.getByRole("button", { name: "Chat" }).click();
    await expect(chat.getByText("Who said this?")).toBeVisible();
    await expect(chat.getByText(question)).toHaveCount(0);
    await expect(chat.getByText("The book's two authors.")).toHaveCount(0);
    await chat.getByRole("button", { name: "Close chat" }).click();
    await backToShelf(app);
  });

  test("lists the book's questions in its details, and opens one at its passage", async () => {
    await goTo(app, "Library");
    await app.getByRole("button", { name: `Info about ${BOOKS.refactoring.title}`, exact: true }).click();
    const details = app.getByRole("dialog", { name: "Book details" });
    // Two notes: the passage's questions and the chapter's.
    await details.getByRole("button", { name: /^Notes\s*2$/ }).click();
    await expect(details.getByRole("button", { name: /Summarize this chapter in one line\./ })).toBeVisible();
    await details.getByRole("button", { name: /Who said this\?/ }).click();
    await expect(details).toHaveCount(0);
    await expect(bookPage(app).getByText(/^“If it stinks, change it\.”/)).toBeInViewport();
    await backToShelf(app);
  });

  test("a phrase is translated from the menu, where the reader put it", async () => {
    const bar = app.getByRole("toolbar", { name: "Actions for the selection" });
    const chat = app.getByRole("region", { name: "Chat" });
    // A phrase: over a whole passage the dictionary's own action is called "Translate" too.
    const phrase = "Kent Beck";
    const select = () => bookPage(app).getByText("by Kent Beck and Martin Fowler").selectText({ text: phrase });
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    // It waits behind "More" with the other things the companion does at one press.
    await select();
    await bar.getByRole("button", { name: "More" }).click();
    for (const name of ["Explain selection", "Define term", "Translate", "Summarize chapter"])
      await expect(app.getByRole("button", { name, exact: true })).toBeVisible();
    await app.keyboard.press("Escape");
    await app.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);

    const settings = await openSettingsPage(app, "Customize", "Selection menu");
    const list = (name: string) => settings.getByRole("list", { name, exact: true });
    const translate = (name: string) => list(name).getByRole("button", { name: "Translate", exact: true });
    await translate("Selection menu: More menu").focus();
    await app.keyboard.press("Enter");
    await app.getByRole("menuitem", { name: "Move to Selection menu" }).click();
    await expect(translate("Selection menu")).toBeVisible();
    await closeSettings(app);

    const asks = turn(isCompanion, "Translate");
    model.respond(asks, { text: "Kent Beck, en español" });
    await select();
    await bar.getByRole("button", { name: "Translate", exact: true }).click();
    await expect(chat.getByText("Kent Beck, en español")).toBeVisible();
    // The phrase went with the request.
    assert(model.requests.some((request) => asks(request) && lastUserText(request).includes(phrase))).toBe(true);
    await chat.getByRole("button", { name: "Close chat" }).click();
    await backToShelf(app);
  });

  test("shows the books it names as cards that follow the shelf", async () => {
    const question = "Which book on my shelf asks questions?";
    const asks = turn(isLibrarian, question);
    model.respond((request) => asks(request) && !hasToolResult(request, "list_books"), {
      toolCalls: [{ name: "list_books", arguments: { search: "提问" } }],
    });
    model.respond(
      (request) => asks(request) && hasToolResult(request, "list_books") && !hasToolResult(request, "present_books"),
      (request) => ({ toolCalls: [{ name: "present_books", arguments: { bookIds: [listedBooks(request)[0]?.id] } }] }),
    );
    model.respond((request) => asks(request) && hasToolResult(request, "present_books"), { text: "This one." });

    await goTo(app, "Agent");
    await startNewConversation(app);
    await app.getByRole("textbox", { name: "Message" }).fill(question);
    await app.getByRole("button", { name: "Send" }).click();
    await expect(app.getByRole("paragraph").filter({ hasText: "This one." })).toBeVisible();
    const card = app.getByRole("main").getByRole("button", { name: /^如何用提问解决问题/ });
    await expect(card).toHaveCount(1);
    await expect(card).not.toContainText("%");

    // The card opens the book; reading on moves the progress the card shows.
    await card.click();
    await expect(app.getByRole("navigation", { name: "Primary navigation" })).toHaveCount(0, { timeout: 20_000 });
    await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 20_000 });
    await showReaderControls(app);
    const slider = app.getByRole("slider", { name: "Reading position" });
    await slider.press("End");
    await expect(slider).toHaveAttribute("aria-valuetext", /^\d+ \/ \d+ · 100%$/);
    await backToShelf(app);
    await goTo(app, "Agent");
    await expect(card).toContainText(/[1-9]\d*%/);

    // Once the book leaves the shelf, the card says so and no longer opens anything.
    await goTo(app, "Library");
    await app.getByRole("button", { name: /^Remove 如何用提问解决问题/ }).click();
    await app
      .getByRole("dialog", { name: "Remove book?" })
      .getByRole("button", { name: "Remove book", exact: true })
      .click();
    await goTo(app, "Agent");
    await expect(app.getByRole("main").getByText("No longer on the shelf")).toBeVisible();
    await expect(card).toHaveCount(0);
  });

  test("regenerates its last answer, and answers the last question afresh once it is edited", async () => {
    const question = "Which of my books is the oldest?";
    const edited = "Which of my books is the newest?";
    const asks = turn(isLibrarian, question);
    model.respond(asks, { text: "Probably the refactoring one." });
    model.respond(asks, { text: "That would be Refactoring." }, { times: 1 });
    model.respond(turn(isLibrarian, edited), { text: "The question book is newer." });

    await goTo(app, "Agent");
    await startNewConversation(app);
    const main = app.getByRole("main");
    await main.getByRole("textbox", { name: "Message" }).fill(question);
    await main.getByRole("button", { name: "Send" }).click();
    const first = main.getByRole("paragraph").filter({ hasText: "That would be Refactoring." });
    await expect(first).toBeVisible();

    // Regenerate replaces the answer: the question is asked again, without the discarded answer.
    await main.getByRole("button", { name: "Regenerate response" }).click();
    await expect(main.getByRole("paragraph").filter({ hasText: "Probably the refactoring one." })).toBeVisible();
    await expect(first).toHaveCount(0);
    const regenerated = model.requests.filter(asks).at(-1);
    assert(regenerated?.messages.some((message) => message.text.includes("That would be Refactoring."))).toBe(false);

    // Editing the question replaces it and its answer, and the edited question is answered afresh.
    await main.getByRole("button", { name: "Edit message" }).click();
    const editor = main.getByRole("textbox", { name: "Edit your message" });
    await expect(editor).toHaveValue(question);
    await editor.fill(edited);
    await editor.press("Enter");
    await expect(main.getByRole("paragraph").filter({ hasText: "The question book is newer." })).toBeVisible();
    await expect(main.getByText(edited)).toBeVisible();
    await expect(main.getByText(question)).toHaveCount(0);
    await expect(main.getByRole("paragraph").filter({ hasText: "Probably the refactoring one." })).toHaveCount(0);
    const answered = model.requests.filter(turn(isLibrarian, edited)).at(-1);
    assert(
      answered?.messages.some(
        (message) => message.text.includes(question) || message.text.includes("Probably the refactoring one."),
      ),
    ).toBe(false);

    // The edit is what the conversation keeps: it survives a trip away from the page.
    await goTo(app, "Library");
    await goTo(app, "Agent");
    await expect(main.getByText(edited)).toBeVisible();
    await expect(main.getByText(question)).toHaveCount(0);
  });

  test("sends the model nothing the tests did not script", () => {
    assert(
      model.unscripted.map((request) => systemText(request).slice(0, 120) || lastUserText(request).slice(0, 120)),
    ).toEqual([]);
  });
});

describe("the agent, on what the app prepares by itself", () => {
  let app: LaunchedApp;
  const model = FakeModel.start();
  answerBackgroundWork(model);
  const books = mkdtempSync(join(tmpdir(), "readaware-e2e-agent-"));
  const question = "What does my PDF say hello to?";

  beforeAll(async () => {
    const { pdf } = await writeFormatBooks(books);
    app = await launchReadAware({ library: [pdf] });
    await connectModel(app, model);
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
    rmSync(books, { recursive: true, force: true });
  });

  test("searches a PDF nobody has opened yet: its text is read first, not answered for as empty", async () => {
    const asks = turn(isLibrarian, question);
    model.respond((request) => asks(request) && !hasToolResult(request, "list_books"), {
      toolCalls: [{ name: "list_books", arguments: {} }],
    });
    model.respond(
      (request) => asks(request) && hasToolResult(request, "list_books") && !hasToolResult(request, "search_book_text"),
      (request) => ({
        toolCalls: [
          { name: "search_book_text", arguments: { bookId: listedBooks(request)[0]?.id, queries: ["hello pdf"] } },
        ],
      }),
    );
    model.respond((request) => asks(request) && hasToolResult(request, "search_book_text"), {
      text: "It says hello to the PDF world.",
    });
    model.respond((request) => isTitleRequest(request) && lastUserText(request).includes(question), {
      text: "Greetings in a PDF",
    });

    await goTo(app, "Agent");
    await app.getByRole("textbox", { name: "Message" }).fill(question);
    await app.getByRole("button", { name: "Send" }).click();
    await expect(app.getByRole("paragraph").filter({ hasText: "hello to the PDF world" })).toBeVisible({
      timeout: 30_000,
    });
    const answered = model.requests.filter(asks).at(-1);
    const found = JSON.parse((answered && toolResult(answered, "search_book_text")) ?? "{}") as {
      hits?: { snippet: string }[];
    };
    assert(found.hits?.[0]?.snippet).toContain("Hello PDF world");
  });

  test("goes back to an earlier conversation when asked", async () => {
    const back = "Take me back to the conversation about the PDF.";
    const asks = turn(isLibrarian, back);
    model.respond((request) => asks(request) && !hasToolResult(request, "query_conversation"), {
      toolCalls: [{ name: "query_conversation", arguments: { request: { operation: "threads" } } }],
    });
    model.respond(
      (request) =>
        asks(request) &&
        hasToolResult(request, "query_conversation") &&
        !hasToolResult(request, "get_host_capabilities"),
      {
        toolCalls: [{ name: "get_host_capabilities", arguments: { query: "manage_conversation" } }],
      },
    );
    model.respond(
      (request) =>
        asks(request) &&
        hasToolResult(request, "get_host_capabilities") &&
        !hasToolResult(request, "manage_conversation"),
      (request) => {
        const { threads } = JSON.parse(toolResult(request, "query_conversation") ?? "{}") as {
          threads: { id: string; title?: string; current?: boolean }[];
        };
        const earlier = threads.find((thread) => thread.title === "Greetings in a PDF" && !thread.current);
        return {
          toolCalls: [
            {
              name: "manage_conversation",
              arguments: { action: "select", target: { kind: "global", id: earlier?.id } },
            },
          ],
        };
      },
    );
    model.respond((request) => asks(request) && hasToolResult(request, "manage_conversation"), {
      text: "You are back in it.",
    });

    await startNewConversation(app);
    await app.getByRole("textbox", { name: "Message" }).fill(back);
    await app.getByRole("button", { name: "Send" }).click();
    // The page shows the earlier conversation, without the one that asked for it.
    const main = app.getByRole("main");
    await expect(main.getByText(question)).toBeVisible({ timeout: 20_000 });
    await expect(main.getByText(back)).toHaveCount(0);
  });

  test("sends the model nothing these tests did not script", () => {
    assert(
      model.unscripted.map((request) => systemText(request).slice(0, 120) || lastUserText(request).slice(0, 120)),
    ).toEqual([]);
  });
});
