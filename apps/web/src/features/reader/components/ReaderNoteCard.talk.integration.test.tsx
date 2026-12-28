/**
 * Talking a passage over in its note card, beside the book's chat: both show
 * one conversation, so what is said in either is in the other at once. The
 * conversation's store is answered natively and the model speaks through the
 * chat transport, one piece at a time.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, useState } from "react";
import { getDefaultStore } from "jotai";
import { AppError } from "@read-aware/core";
import { connectAI, disconnectAI } from "@tests/helpers/ai-connection";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { BookChatProvider } from "@/features/ai";
import { ChatPanel } from "@/features/ai/components/ChatPanel";
import { getChatTransport, setChatTransport } from "@/features/ai/lib/chat-transport";
import type { ChatStreamChunk, ChatTurnRequest } from "@/features/ai/lib/chat-types";
import { composerDraftsAtom } from "@/features/ai/state/composer-drafts";
import { ReaderNoteCard } from "./ReaderNoteCard";

const original = getChatTransport();
const passage = { text: "The hollow road", cfiRange: "epubcfi(/6/4!/4/2)", chapterHref: "one.xhtml" };
let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  app.window.HTMLElement.prototype.scrollTo = () => {};
  getDefaultStore().set(composerDraftsAtom, new Map());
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

/** A model the test speaks for. */
function model() {
  const requests: ChatTurnRequest[] = [];
  let feed = Promise.withResolvers<ChatStreamChunk | "end" | Error>();
  setChatTransport({
    async *sendTurn(request, signal) {
      requests.push(request);
      const aborted = new Promise<never>((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))),
      );
      // The race below is where a stop is met; one after the answer ended has nobody waiting.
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
  return { requests, say };
}

let book = 0;
/** The open book with the passage's note card over it and its chat beside. */
async function open({ held = false, shows = "Ask about this book" }: { held?: boolean; shows?: string } = {}) {
  const events: string[] = [];
  function Reader() {
    const [text, setText] = useState("");
    return (
      <BookChatProvider bookId={`talk-${book}`} bookTitle="Walden">
        <ReaderNoteCard
          open
          phone={false}
          anchorRect={null}
          target={passage}
          onOpenChat={() => events.push("open chat")}
          notes={[]}
          editingId={null}
          text={text}
          onTextChange={setText}
          onEdit={() => {}}
          onDelete={() => {}}
          onDone={() => events.push("done")}
          doneShortcut={null}
          marks={null}
          held={held ? { onDiscard: () => {} } : null}
        />
        <section aria-label="Chat">
          <ChatPanel />
        </section>
      </BookChatProvider>
    );
  }
  book++;
  await app.render(<Reader />);
  await app.screen.findByText(shows);
  return events;
}
const card = () => app.within(app.screen.getByRole("group", { name: "Notes on this passage" }));
const chat = () => app.within(app.screen.getByRole("region", { name: "Chat" }));
const field = () => card().getByRole<HTMLTextAreaElement>("textbox", { name: "Your note" });
const talk = () => card().getByRole<HTMLButtonElement>("button", { name: "Talk it over" });

test("what is written in the card is talked over there, and the chat has the same turn", async () => {
  const { requests, say } = model();
  await open();
  await app.user.type(field(), "Which road is this?");
  await app.user.click(talk());

  // The words went to the conversation: they are no longer a draft to be kept as a note.
  expect(field().value).toBe("");
  expect(requests[0]?.message.attachments).toEqual([{ kind: "selection", ...passage }]);
  expect(card().getByText("Which road is this?")).toBeDefined();
  expect(chat().getByText("Which road is this?")).toBeDefined();
  // While the answer is written there is nothing to delete, and stopping takes the place of saying more.
  expect(card().queryByRole("button", { name: "Delete question" }) === null).toBe(true);
  expect(card().getByRole("button", { name: "Stop generating" })).toBeDefined();

  await say({ type: "text", text: "The one to the pond." });
  await say("end");
  expect(await card().findByText("The one to the pond.")).toBeDefined();
  expect(await chat().findByText("The one to the pond.")).toBeDefined();
  expect(await card().findByRole("button", { name: "Delete question" })).toBeDefined();

  // Going on takes words: the passage alone was already talked about.
  expect(talk().disabled).toBe(true);
  await app.user.type(field(), "Who walks it?");
  await app.user.click(talk());
  expect(requests).toHaveLength(2);
  expect(requests[1]?.message.attachments).toEqual([{ kind: "selection", ...passage }]);
});

test("a passage can be handed over without a word", async () => {
  const { requests } = model();
  await open();
  await app.user.click(talk());
  expect(requests).toHaveLength(1);
  expect(requests[0]?.message.attachments).toEqual([{ kind: "selection", ...passage }]);
});

test("while the chat is being answered the card says why it has to wait, and keeps the words", async () => {
  const { requests, say } = model();
  await open();
  await app.user.type(chat().getByRole("textbox", { name: "Message" }), "What is the book about?{Enter}");
  await app.user.type(field(), "Which road is this?");
  expect(card().getByText("Still answering elsewhere in this book.")).toBeDefined();
  expect(talk().disabled).toBe(true);
  // What the chat is asked in general is not about the passage.
  expect(card().queryByText("What is the book about?") === null).toBe(true);

  await say({ type: "text", text: "Living by a pond." });
  await say("end");
  await chat().findByText("Living by a pond.");
  await app.user.click(talk());
  expect(requests).toHaveLength(2);
});

test("an answer that failed says so in the card and is asked for again there", async () => {
  const { requests, say } = model();
  await open();
  await app.user.type(field(), "Which road is this?");
  await app.user.click(talk());
  await say(new AppError("ai/provider", "the service is down"));
  const failure = app.within(await card().findByRole("alert"));
  await app.user.click(failure.getByRole("button", { name: "Retry" }));
  expect(requests).toHaveLength(2);
  await say({ type: "text", text: "The one to the pond." });
  await say("end");
  expect(await card().findByText("The one to the pond.")).toBeDefined();
  expect(card().queryByRole("alert") === null).toBe(true);
});

test("with no AI connected, talking opens the chat, which says how to connect one", async () => {
  await disconnectAI();
  const events = await open({ shows: "AI isn’t set up yet" });
  await app.user.type(field(), "Which road is this?");
  await app.user.click(talk());
  expect(events).toEqual(["open chat"]);
  expect(field().value).toBe("Which road is this?");
});

test("a card held by its book's removal says nothing more to the conversation", async () => {
  await open({ held: true });
  expect(card().queryByRole("button", { name: "Talk it over" }) === null).toBe(true);
});
