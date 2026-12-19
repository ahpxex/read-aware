import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { expect, type LaunchedApp } from "@ahpx/understudy";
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
import { launchReadAware } from "./readaware";
import { BOOKS, backToShelf, bookPage, goTo, goToChapter3, openBook, showReaderControls } from "./ui";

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
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file] });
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

    await app.getByRole("button", { name: "Threads" }).click();
    await expect(app.getByRole("button", { name: /Books by Martin Fowler/ })).toBeVisible();
    await app.keyboard.press("Escape");
  });

  test("opens a book when the agent decides to", async () => {
    const question = "Open the refactoring book for me.";
    const asks = turn(isLibrarian, question);
    model.respond((request) => asks(request) && !hasToolResult(request, "list_books"), {
      toolCalls: [{ name: "list_books", arguments: { search: "Refactoring" } }],
    });
    model.respond(
      (request) => asks(request) && hasToolResult(request, "list_books") && !hasToolResult(request, "open_book"),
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

  test("keeps a message typed right after New conversation in the new conversation", async () => {
    const question = "Which of my books is the shortest?";
    model.respond(turn(isLibrarian, question), { text: "There is only the one." });

    await goTo(app, "Agent");
    await expect(app.getByRole("paragraph").filter({ hasText: "It is open." })).toBeVisible();
    // No pause for the switch: the reader types and sends at once.
    await app.getByRole("button", { name: "New conversation" }).click();
    await app.getByRole("textbox", { name: "Message" }).fill(question);
    await app.getByRole("button", { name: "Send" }).click();
    await expect(app.getByRole("paragraph").filter({ hasText: "There is only the one." })).toBeVisible();
    await expect(app.getByRole("paragraph").filter({ hasText: "It is open." })).toHaveCount(0);
    const request = model.requests.filter(turn(isLibrarian, question)).at(-1);
    assert(request?.messages.some((message) => message.text.includes("Open the refactoring book for me."))).toBe(false);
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
    await app.getByRole("button", { name: "Ask AI about this" }).click();
    const chat = app.getByRole("region", { name: "AI chat" });
    await expect(chat.getByText(passage)).toBeVisible();
    await chat.getByRole("textbox", { name: "Message" }).fill(question);
    await chat.getByRole("button", { name: "Send" }).click();
    await expect(chat.getByRole("paragraph").filter({ hasText: "Grandma Beck, on child-rearing." })).toBeVisible();
    await expect(chat.getByRole("button", { name: "1 tool call" })).toBeVisible();
    await expect(chat.getByRole("button", { name: "Remove passage" })).toHaveCount(0);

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

  test("keeps the book's conversation with the book", async () => {
    const chat = app.getByRole("region", { name: "AI chat" });
    await chat.getByRole("button", { name: "Close chat" }).click();
    await backToShelf(app);
    await openBook(app, BOOKS.refactoring.title);
    await showReaderControls(app);
    await app.getByRole("button", { name: "Chat" }).click();
    await expect(chat.getByText("Who said this?")).toBeVisible();
    await expect(chat.getByRole("paragraph").filter({ hasText: "Grandma Beck, on child-rearing." })).toBeVisible();
  });

  test("does not bring back a passage already asked about when the book is reopened", async () => {
    // The previous test reopened the book and opened its chat.
    const chat = app.getByRole("region", { name: "AI chat" });
    await expect(chat.getByText("Who said this?")).toBeVisible();
    await expect(chat.getByRole("button", { name: "Remove passage" })).toHaveCount(0);
  });

  test("reports a failed answer and answers on retry", async () => {
    const question = "Summarize this chapter in one line.";
    const asks = turn(isCompanion, question);
    model.respond(asks, { text: "Code smells tell you when to refactor." });
    model.respond(asks, { error: { status: 500, message: "Internal server error" } }, { times: 1 });

    const chat = app.getByRole("region", { name: "AI chat" });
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

  test("sends the model nothing the tests did not script", () => {
    assert(
      model.unscripted.map((request) => systemText(request).slice(0, 120) || lastUserText(request).slice(0, 120)),
    ).toEqual([]);
  });
});
