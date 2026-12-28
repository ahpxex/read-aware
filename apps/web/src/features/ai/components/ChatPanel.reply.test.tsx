/**
 * A reply as the reader follows it in a book's chat: what stands on screen
 * before, while and after it arrives, how it is stopped, what a failure
 * leaves, the images a question carries, and what happens when the panel goes
 * away. The conversation's store and the image pipeline are answered natively
 * and the model speaks through the chat transport, one piece at a time.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { getDefaultStore } from "jotai";
import { AppError } from "@read-aware/core";
import { connectAI, disconnectAI } from "@tests/helpers/ai-connection";
import { BookChatPanel } from "@tests/helpers/book-chat-panel";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { conversationSnapshot } from "@/domain/conversation-control";
import { getChatTransport, setChatTransport } from "../lib/chat-transport";
import type { ChatStreamChunk, ChatTurnRequest } from "../lib/chat-types";
import { askAiAdoptedIdAtom, askAiRequestAtom } from "../state/chat-intent";
import { composerDraftsAtom, updateComposerDraftAtom } from "../state/composer-drafts";

const original = getChatTransport();
const store = getDefaultStore();
let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  app.window.HTMLElement.prototype.scrollTo = () => {};
  store.set(askAiRequestAtom, null);
  store.set(askAiAdoptedIdAtom, null);
  store.set(composerDraftsAtom, new Map());
  app.native.answer("ai_chat_marks", []);
  app.native.answer("ai_chat_load", []).answer("ai_chat_commit", (args: { events: unknown[] }) => ({
    appended: args.events.length,
    applied: args.events.length,
  }));
  await connectAI(app);
});
afterEach(async () => {
  setChatTransport(original);
  await disconnectAI();
  await app.cleanup();
});

/** A model the test speaks for: each `say` is a piece the panel receives. */
function model() {
  const requests: ChatTurnRequest[] = [];
  let feed = Promise.withResolvers<ChatStreamChunk | "end" | Error>();
  let stopped = false;
  setChatTransport({
    async *sendTurn(request, signal) {
      requests.push(request);
      const aborted = new Promise<never>((_resolve, reject) =>
        signal?.addEventListener("abort", () => {
          stopped = true;
          reject(new DOMException("Aborted", "AbortError"));
        }),
      );
      // The race below is where a stop is met; one that comes after the answer ended has nobody waiting.
      aborted.catch(() => {});
      while (true) {
        const next = await Promise.race([feed.promise, aborted]);
        feed = Promise.withResolvers();
        if (next === "end") return;
        if (next instanceof Error) throw next;
        yield next;
      }
    },
  });
  const say = (next: ChatStreamChunk | "end" | Error) =>
    act(async () => {
      feed.resolve(next);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  return { requests, say, stopped: () => stopped };
}

let book = 0;
/** Opens a book's chat no other test used, with its conversation read. */
async function open() {
  const bookId = `walden-reply-${++book}`;
  await app.render(<BookChatPanel bookId={bookId} bookTitle="Walden" />);
  await app.screen.findByText("Ask about this book");
  return bookId;
}
const composer = () => app.screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const ask = (question: string) => app.user.type(composer(), `${question}{Enter}`);
const button = (name: string) => app.screen.queryByRole<HTMLButtonElement>("button", { name });

test("an empty message is not sent, and Send turns into Stop while a reply arrives", async () => {
  const { requests, say } = model();
  await open();
  expect(button("Send")!.disabled).toBe(true);
  await ask("   ");
  expect(requests).toEqual([]);

  await app.user.clear(composer());
  await ask("How deep is the pond?");
  // The reader's question stands, the composer is free, and the wait shows.
  expect(await app.screen.findByText("How deep is the pond?")).toBeDefined();
  expect(composer().value).toBe("");
  expect(await app.screen.findByText("Thinking…")).toBeDefined();
  expect(button("Send")).toBeNull();
  expect(button("Stop generating")).not.toBeNull();
  // Nothing can be redone while the reply is under way.
  expect(button("Regenerate response")).toBeNull();
  expect(button("Edit message")).toBeNull();
  // Writing the next question is fine; sending it waits.
  await ask("And how wide?");
  expect(requests).toHaveLength(1);
  expect(composer().value).toBe("And how wide?");

  await say({ type: "status", status: "Reading chapter 9…" });
  expect(await app.screen.findByText("Reading chapter 9…")).toBeDefined();
  expect(app.screen.queryByText("Thinking…")).toBeNull();

  await say({ type: "text", text: "A hundred and " });
  expect(await app.screen.findByText("A hundred and")).toBeDefined();
  expect(app.screen.queryByText("Reading chapter 9…")).toBeNull();
  await say({ type: "text", text: "two feet." });
  await say("end");
  expect(await app.screen.findByText("A hundred and two feet.")).toBeDefined();
  await eventually(() => expect(button("Send")).not.toBeNull());
  expect(button("Stop generating")).toBeNull();
  await eventually(() => expect(button("Regenerate response")).not.toBeNull());
});

test("only the last reply can be regenerated and only the last question edited", async () => {
  const { say } = model();
  await open();
  for (const [question, answer] of [
    ["First question?", "First answer."],
    ["Second question?", "Second answer."],
  ] as const) {
    await ask(question);
    await say({ type: "text", text: answer });
    await say("end");
    await app.screen.findByText(answer);
    await eventually(() => expect(button("Send")).not.toBeNull());
  }
  await eventually(() => expect(app.screen.getAllByRole("button", { name: "Copy message" })).toHaveLength(4));
  expect(app.screen.getAllByRole("button", { name: "Regenerate response" })).toHaveLength(1);
  await app.user.click(app.screen.getByRole("button", { name: "Edit message" }));
  expect(app.screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit your message" }).value).toBe(
    "Second question?",
  );
  // The first question and both answers stay; the edited one is in the editor.
  expect(app.screen.getByText("First question?")).toBeDefined();
  await app.user.clear(app.screen.getByRole("textbox", { name: "Edit your message" }));
  // Neither the editor's Send nor the empty composer's has anything to send.
  expect(app.screen.getAllByRole<HTMLButtonElement>("button", { name: "Send" }).map((send) => send.disabled)).toEqual([
    true,
    true,
  ]);
  await app.user.click(app.screen.getByRole("button", { name: "Cancel" }));
  expect(app.screen.queryByRole("textbox", { name: "Edit your message" })).toBeNull();
  expect(app.screen.getByText("Second question?")).toBeDefined();
});

test("a stopped reply keeps the words that arrived, says nothing failed, and can be asked for again", async () => {
  const { requests, say, stopped } = model();
  await open();
  await ask("How deep is the pond?");
  await say({ type: "text", text: "It is a hundred" });
  await app.screen.findByText("It is a hundred");
  await app.user.click(button("Stop generating")!);
  expect(stopped()).toBe(true);
  await eventually(() => expect(button("Send")).not.toBeNull());
  expect(app.screen.getByText("It is a hundred")).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();

  await app.user.click(await app.screen.findByRole("button", { name: "Regenerate response" }));
  await eventually(() => expect(requests).toHaveLength(2));
  expect(requests[1]).toMatchObject({ reset: true, retry: false, history: [] });
  expect(requests[1]!.message.content).toBe("How deep is the pond?");
  expect(app.screen.queryByText("It is a hundred")).toBeNull();
  await say({ type: "text", text: "102 feet." });
  await say("end");
  expect(await app.screen.findByText("102 feet.")).toBeDefined();
});

test("a reply stopped before a word leaves the question, with nothing failed and a way to ask again", async () => {
  const { requests } = model();
  await open();
  await ask("How deep is the pond?");
  await app.screen.findByText("Thinking…");
  await app.user.click(button("Stop generating")!);
  await eventually(() => expect(button("Send")).not.toBeNull());
  expect(app.screen.getByText("How deep is the pond?")).toBeDefined();
  expect(app.screen.queryByText("Thinking…")).toBeNull();
  expect(app.screen.queryByRole("alert")).toBeNull();
  await app.user.click(await app.screen.findByRole("button", { name: "Regenerate response" }));
  await eventually(() => expect(requests).toHaveLength(2));
});

test("a reply that breaks off keeps its words beside the failure, and Retry resumes that question", async () => {
  const { requests, say } = model();
  await open();
  await ask("How deep is the pond?");
  await say({ type: "text", text: "He measured it" });
  await say(new AppError("ai/network", "socket hang up at 10.0.0.1"));
  const alert = await app.screen.findByRole("alert");
  expect(app.screen.getByText("He measured it")).toBeDefined();
  expect(alert.textContent).not.toContain("socket hang up");
  // The failure carries the retry; the reply's own row does not repeat it.
  expect(button("Regenerate response")).toBeNull();
  await app.user.click(app.within(alert).getByRole("button", { name: "Retry" }));
  await eventually(() => expect(requests).toHaveLength(2));
  expect(requests[1]).toMatchObject({ retry: true, reset: false });
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("a reply's cards stand between its words, where the model showed them", async () => {
  const { say } = model();
  await open();
  await ask("What else did he write?");
  await say({ type: "text", text: "Start with this one:" });
  await say({
    type: "reference",
    id: "present",
    reference: { kind: "books", books: [{ bookId: "cape-cod", title: "Cape Cod", author: "H. D. Thoreau" }] },
  });
  // The cards are there and the model still works on the rest.
  const card = await app.screen.findByText("Cape Cod");
  expect(await app.screen.findByText("Thinking…")).toBeDefined();
  await say({ type: "text", text: "It is shorter." });
  await say("end");
  const after = await app.screen.findByText("It is shorter.");
  await eventually(() => expect(app.screen.queryByText("Thinking…")).toBeNull());
  const before = app.screen.getByText("Start with this one:");
  const order = (a: Node, b: Node) => a.compareDocumentPosition(b) & 4;
  expect(order(before, app.screen.getByText("Cape Cod"))).toBe(4);
  expect(order(app.screen.getByText("Cape Cod"), after)).toBe(4);
  expect(card).toBeDefined();
});

test("a question the model asks waits on the reader, not on the model", async () => {
  const { say } = model();
  await open();
  await ask("Which edition?");
  const request = {
    id: "ask-edition",
    threadKey: "book:walden",
    kind: "question",
    question: "Which one do you own?",
    options: [{ id: "first", label: "The first" }],
    allowCustom: false,
  } as const;
  await say({ type: "interaction", phase: "request", request: { ...request, options: [...request.options] } });
  expect(await app.screen.findByRole("heading", { name: "Which one do you own?" })).toBeDefined();
  expect(app.screen.queryByText("Thinking…")).toBeNull();
  await say({
    type: "interaction",
    phase: "response",
    id: "ask-edition",
    answer: { optionId: "first", text: "The first" },
  });
  // Answered: the model is at work again.
  expect(await app.screen.findByRole("button", { name: "Answered · Which one do you own?" })).toBeDefined();
  expect(await app.screen.findByText("Thinking…")).toBeDefined();
});

test("the work behind a reply is open while it runs, folds when the answer starts, and stays as the reader sets it", async () => {
  const { say } = model();
  await open();
  await ask("Where does he say that?");
  await say({ type: "thinking", text: "Look in the second chapter." });
  const group = await app.screen.findByRole("button", { name: /Thinking…$/ });
  expect(group.getAttribute("aria-expanded")).toBe("true");
  expect(await app.screen.findByText("Look in the second chapter.")).toBeDefined();

  await say({ type: "text", text: "In the second chapter." });
  await eventually(() =>
    expect(app.screen.getByRole("button", { name: "Thought process" }).getAttribute("aria-expanded")).toBe("false"),
  );
  await app.user.click(app.screen.getByRole("button", { name: "Thought process" }));
  expect(app.screen.getByRole("button", { name: "Thought process" }).getAttribute("aria-expanded")).toBe("true");
  await say({ type: "text", text: " Near the end." });
  await app.screen.findByText("In the second chapter. Near the end.");
  expect(app.screen.getByRole("button", { name: "Thought process" }).getAttribute("aria-expanded")).toBe("true");
});

test("a passage can be taken off the question before it is sent, and a passage alone is a question", async () => {
  const { requests, say } = model();
  const bookId = await open();
  const passage = {
    kind: "selection",
    text: "I went to the woods",
    cfiRange: "epubcfi(/6/4!/4/2,/1:0,/1:19)",
    chapterHref: "ch1.xhtml",
  } as const;
  const attach = () =>
    act(async () =>
      store.set(updateComposerDraftAtom, { kind: "book", id: bookId }, (draft) => ({ ...draft, passage })),
    );
  await attach();
  expect(composer().placeholder).toBe("Ask about this passage…");
  await app.user.click(app.screen.getByRole("button", { name: "Remove passage" }));
  expect(app.screen.queryByText("I went to the woods")).toBeNull();
  expect(composer().placeholder).toBe("Ask about this book…");
  expect(button("Send")!.disabled).toBe(true);

  await attach();
  await app.user.click(button("Send")!);
  await eventually(() => expect(requests).toHaveLength(1));
  expect(requests[0]!.message).toMatchObject({ content: "", attachments: [passage] });
  // It stands on the reader's turn, and stays in the composer for a follow-up.
  expect(app.screen.getAllByText("I went to the woods")).toHaveLength(2);
  await app.user.click(button("Remove passage")!);
  // Taken off the next question, it is still what this one asked about.
  expect(app.screen.getAllByText("I went to the woods")).toHaveLength(1);
  await say("end");
});

/** The image pipeline as the shell runs it: the file goes into a resource and comes back as a PNG. */
function imagePipeline() {
  app.window.URL.createObjectURL = () => "blob:preview";
  app.window.URL.revokeObjectURL = () => {};
  app.native
    .answer("resource_create", { id: "resource-1", size: 0 })
    .answer("resource_append", (bytes: Uint8Array) => bytes.byteLength)
    .answer("resource_commit", null)
    .answer("resource_image_preview", () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer)
    .answer("resource_release", null)
    .answer("web_image_cache_put", null)
    .answer("web_image_cache_get", () => new Uint8Array([1, 0x89, 0x50, 0x4e, 0x47]).buffer);
}
const picture = (name: string) => new app.window.File([new Uint8Array([1, 2, 3])], name, { type: "image/png" });
/** The picker has no accessible name: it is the hidden input behind "Attach image". */
const picker = () => app.document.querySelector<HTMLInputElement>("input[type=file]")!;

test("a message carries up to four images; a fifth is refused in words and keeps the four", async () => {
  const { requests, say } = model();
  await open();
  imagePipeline();
  await app.user.upload(picker(), ["a.png", "b.png", "c.png"].map(picture));
  await eventually(() => expect(app.screen.getAllByRole("img")).toHaveLength(3));
  await app.user.upload(picker(), [picture("d.png")]);
  await eventually(() => expect(app.screen.getAllByRole("img")).toHaveLength(4));

  await app.user.upload(picker(), [picture("e.png")]);
  expect(
    await app.screen.findByText("That's more pictures than the AI can look at. Use fewer or smaller ones."),
  ).toBeDefined();
  expect(app.screen.getAllByRole("img")).toHaveLength(4);

  await app.user.click(button("Send")!);
  await eventually(() => expect(requests).toHaveLength(1));
  expect(requests[0]!.message.attachments!.map((item) => item.kind === "image" && item.name)).toEqual([
    "a.png",
    "b.png",
    "c.png",
    "d.png",
  ]);
  await say("end");
});

test("a closed chat is no longer a conversation the app can act on, and another book's takes its place", async () => {
  model();
  const first = await open();
  const bound = () => conversationSnapshot().sessions.map((session) => session.id);
  expect(bound()).toEqual([first]);
  const second = await open();
  expect(bound()).toEqual([second]);
  await app.render(null);
  expect(bound()).toEqual([]);
});

test("a book's empty chat says that AI is not set up, and where to do it", async () => {
  await disconnectAI();
  await app.render(<BookChatPanel bookId="walden" bookTitle="Walden" />);
  expect(await app.screen.findByRole("heading", { name: "AI isn’t set up yet" })).toBeDefined();
  expect(app.screen.getByRole("button", { name: "Open settings" })).toBeDefined();
  expect(app.screen.queryByText("Ask about this book")).toBeNull();
});
