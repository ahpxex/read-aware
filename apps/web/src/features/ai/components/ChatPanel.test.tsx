/**
 * The reader's chat about one book as the desktop app runs it: the panel, its
 * transcript and composer, `useBookConversation`, the reader's dispatches into
 * it (`askAiRequestAtom`: a passage to ask about), the live-turn store and the conversation store's commit, with only the native
 * store answered (`ai_chat_load`, `ai_chat_commit`) and the model standing in
 * at the chat transport seam (`setChatTransport`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act, useState } from "react";
import { BookChatPanel } from "@tests/helpers/book-chat-panel";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { getChatTransport, setChatTransport } from "../lib/chat-transport";
import type { ChatStreamChunk, ChatTurnRequest } from "../lib/chat-types";
import { askAiAdoptedIdAtom, askAiRequestAtom } from "../state/chat-intent";

const original = getChatTransport();
let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // The reader's marks on replies are read with every conversation shown; none here.
  app.native.answer("ai_chat_marks", []);
  app.window.HTMLElement.prototype.scrollTo = () => {};
  getDefaultStore().set(askAiRequestAtom, null);
  getDefaultStore().set(askAiAdoptedIdAtom, null);
});
afterEach(async () => {
  setChatTransport(original);
  await app.cleanup();
});

type Commit = { conversationId: string; events: Array<{ type: string; payload: Record<string, unknown> }> };
const accept = (args: Commit) => ({ appended: args.events.length, applied: args.events.length });

/** A model that answers each turn with `reply(request)`. */
function model(reply: (request: ChatTurnRequest) => string): ChatTurnRequest[] {
  const requests: ChatTurnRequest[] = [];
  setChatTransport({
    async *sendTurn(request) {
      requests.push(request);
      yield { type: "text", text: reply(request) } satisfies ChatStreamChunk;
    },
  });
  return requests;
}

test("a passage asked about goes into the composer and is sent with the question", async () => {
  const requests = model(() => "A cabin.");
  app.native.answer("ai_chat_load", []).answer("ai_chat_commit", accept);
  getDefaultStore().set(askAiRequestAtom, {
    id: "ask-4",
    bookId: "walden-4",
    attachment: {
      kind: "selection",
      text: "I went to the woods",
      cfiRange: "epubcfi(/6/4!/4/2,/1:0,/1:19)",
      chapterHref: "ch1.xhtml",
    },
  });
  await app.render(<BookChatPanel bookId="walden-4" bookTitle="Walden" />);
  await app.screen.findByText(/I went to the woods/);
  await app.user.type(await app.screen.findByRole("textbox", { name: "Message" }), "Where?{Enter}");
  expect(await app.screen.findByText("A cabin.")).toBeDefined();
  expect(requests[0]!.message.attachments).toMatchObject([{ kind: "selection", text: "I went to the woods" }]);
});

test("each book's chat keeps its own unsent question and passage when the reader moves to another book and back", async () => {
  app.native.answer("ai_chat_load", []);
  getDefaultStore().set(askAiRequestAtom, {
    id: "ask-5",
    bookId: "walden-5",
    attachment: {
      kind: "selection",
      text: "I went to the woods",
      cfiRange: "epubcfi(/6/4!/4/2,/1:0,/1:19)",
      chapterHref: "ch1.xhtml",
    },
  });
  const composer = async () => (await app.screen.findByRole("textbox", { name: "Message" })) as HTMLTextAreaElement;
  await app.render(<BookChatPanel bookId="walden-5" bookTitle="Walden" />);
  await app.screen.findByText(/I went to the woods/);
  await app.user.type(await composer(), "Why the woods");

  await app.render(<BookChatPanel bookId="dune-5" bookTitle="Dune" />);
  await eventually(() => expect(app.screen.queryByText(/I went to the woods/)).toBeNull());
  expect((await composer()).value).toBe("");
  await app.user.type(await composer(), "What is the spice");

  await app.render(<BookChatPanel bookId="walden-5" bookTitle="Walden" />);
  expect(await app.screen.findByText(/I went to the woods/)).toBeDefined();
  expect((await composer()).value).toBe("Why the woods");

  await app.render(<BookChatPanel bookId="dune-5" bookTitle="Dune" />);
  expect((await composer()).value).toBe("What is the spice");
});

test("sending from a book's chat clears that book's draft only, and keeps its passage for a follow-up", async () => {
  const requests = model(() => "A cabin.");
  app.native.answer("ai_chat_load", []).answer("ai_chat_commit", accept);
  const composer = async () => (await app.screen.findByRole("textbox", { name: "Message" })) as HTMLTextAreaElement;
  await app.render(<BookChatPanel bookId="dune-6" bookTitle="Dune" />);
  await app.user.type(await composer(), "What is the spice");
  // The reader asks about a passage in another book, which opens that book's chat.
  await act(async () =>
    getDefaultStore().set(askAiRequestAtom, {
      id: "ask-6",
      bookId: "walden-6",
      attachment: { kind: "selection", text: "I went to the woods", cfiRange: null, chapterHref: null },
    }),
  );
  await app.render(<BookChatPanel bookId="walden-6" bookTitle="Walden" />);
  await app.screen.findByRole("button", { name: "Remove passage" });
  await app.user.type(await composer(), "Where?{Enter}");

  expect(await app.screen.findByText("A cabin.")).toBeDefined();
  expect(requests[0]!.message.attachments).toMatchObject([{ kind: "selection", text: "I went to the woods" }]);
  expect((await composer()).value).toBe("");
  // The passage went with the message and stays: what is asked next follows up on it.
  expect(app.screen.getByRole("button", { name: "Remove passage" })).toBeDefined();
  expect((await composer()).placeholder).toBe("Follow up on this passage…");

  await app.render(<BookChatPanel bookId="dune-6" bookTitle="Dune" />);
  expect((await composer()).value).toBe("What is the spice");
});

test("a passage asked about while the panel is still hidden puts the caret in the composer once it shows, and only then", async () => {
  app.native.answer("ai_chat_load", []);
  // The host reveals the panel after the dispatch, as when the reader's chrome comes back with it.
  let show!: (shown: boolean) => void;
  function Host() {
    const [revealed, setRevealed] = useState(false);
    show = setRevealed;
    return <BookChatPanel bookId="walden" bookTitle="Walden" revealed={revealed} />;
  }
  getDefaultStore().set(askAiRequestAtom, {
    id: "ask-passage",
    bookId: "walden",
    attachment: {
      kind: "selection",
      text: "I went to the woods.",
      cfiRange: "epubcfi(/6/4!/4/2,/1:0,/1:20)",
      chapterHref: null,
    },
  });
  await app.render(<Host />);
  const message = await app.screen.findByRole("textbox", { name: "Message" });
  await frames(3);
  expect(app.document.activeElement).not.toBe(message);

  await act(async () => show(true));
  await eventually(() => expect(app.document.activeElement).toBe(message));

  // Shown again later (the chrome coming back), it leaves the caret where it is.
  message.blur();
  await act(async () => show(false));
  await act(async () => show(true));
  await frames(3);
  expect(app.document.activeElement).not.toBe(message);
});

test("the caret waits for a panel whose first frames are still hidden", async () => {
  app.native.answer("ai_chat_load", []);
  // The slide-in animates `visibility`: revealed, the panel may not be drawn yet.
  let draw!: (drawn: boolean) => void;
  function Host() {
    const [drawn, setDrawn] = useState(false);
    draw = setDrawn;
    return (
      <div style={{ visibility: drawn ? "visible" : "hidden" }}>
        <BookChatPanel bookId="walden" bookTitle="Walden" focusRequestId={1} />
      </div>
    );
  }
  await app.render(<Host />);
  // Hidden, it has no accessible name to find it by; it is the panel's only field.
  const message = await app.screen.findByRole("textbox", { hidden: true });
  await frames(3);
  expect(app.document.activeElement).not.toBe(message);
  await act(async () => draw(true));
  await eventually(() => expect(app.document.activeElement).toBe(message));
});

/** Lets the window run `count` animation frames. */
async function frames(count: number) {
  for (let index = 0; index < count; index++)
    await act(() => new Promise<void>((resolve) => app.window.requestAnimationFrame(() => resolve())));
}
