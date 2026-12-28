/**
 * A thread opened in the notes panel: one place's part of the book's
 * conversation, read from the store, gone on with there. The conversation is
 * answered natively and the model speaks through the chat transport.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { connectAI, disconnectAI } from "@tests/helpers/ai-connection";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { QuestionThread } from "@/features/annotations";
import { getChatTransport, setChatTransport } from "../lib/chat-transport";
import type { ChatMessage, ChatTurnRequest } from "../lib/chat-types";
import { conversationNotes } from "../lib/conversation-notes";
import { questionThread } from "../lib/question-threads";
import { composerDraftsAtom } from "../state/composer-drafts";
import { BookChatProvider } from "./BookChatProvider";
import { ChatPanel } from "./ChatPanel";
import { PlaceThread } from "./PlaceThread";

const original = getChatTransport();
const passage = { text: "The hollow road", cfiRange: "epubcfi(/6/4!/4/2)", chapterHref: "one.xhtml" };
const at = (minute: number) => `2026-12-20T10:${String(minute).padStart(2, "0")}:00.000Z`;
const messages: ChatMessage[] = [
  {
    id: "q1",
    role: "user",
    content: "Which road is this?",
    createdAt: at(1),
    attachments: [{ kind: "selection", ...passage }],
  },
  { id: "a1", role: "assistant", content: "The one to the pond.", createdAt: at(2) },
  { id: "q2", role: "user", content: "What is the chapter about?", createdAt: at(3), chapterHref: "one.xhtml" },
  { id: "a2", role: "assistant", content: "Living deliberately.", createdAt: at(4) },
];

let app: AppDom;
let requests: ChatTurnRequest[];
let went: string[];
beforeEach(async () => {
  app = await installAppDom();
  app.window.HTMLElement.prototype.scrollTo = () => {};
  getDefaultStore().set(composerDraftsAtom, new Map());
  app.native
    .answer("ai_chat_marks", [])
    .answer("ai_chat_load", ({ conversationId }: { conversationId: string }) =>
      messages.map(({ attachments, ...message }, seq) => ({
        ...message,
        conversationId,
        seq,
        ...(attachments && { attachmentsJson: JSON.stringify(attachments) }),
      })),
    )
    .answer("ai_chat_commit", (args: { events: unknown[] }) => ({
      appended: args.events.length,
      applied: args.events.length,
    }));
  requests = [];
  went = [];
  setChatTransport({
    async *sendTurn(request) {
      requests.push(request);
      yield { type: "text", text: "Thoreau walks it." };
    },
  });
  await connectAI(app);
});
afterEach(async () => {
  setChatTransport(original);
  await disconnectAI();
  await app.cleanup();
});

let book = 0;
/** The thread on `key`, beside the book's whole chat. */
async function open(key: string) {
  const bookId = `walden-notes-${++book}`;
  const thread: QuestionThread = conversationNotes(bookId, messages)
    .map(questionThread)
    .find(({ placeKey }) => placeKey === key)!;
  await app.render(
    <BookChatProvider bookId={bookId} bookTitle="Walden">
      <PlaceThread
        thread={thread}
        chapterLabel="Economy"
        onBack={() => went.push("back")}
        onShowPassage={(cfi) => went.push(cfi)}
      />
      <section aria-label="Chat">
        <ChatPanel />
      </section>
    </BookChatProvider>,
  );
  await app.screen.findByRole("list");
}
const panel = () => app.within(app.screen.getByRole("group", { name: "Conversation about this place" }));
const chat = () => app.within(app.screen.getByRole("region", { name: "Chat" }));

test("a passage's thread shows what was said about it only, and leads to the passage and back", async () => {
  await open(`passage:${passage.cfiRange}`);
  expect(panel().getByText("Which road is this?")).toBeDefined();
  expect(panel().getByText("The one to the pond.")).toBeDefined();
  expect(panel().queryByText("What is the chapter about?") === null).toBe(true);
  await app.user.click(panel().getByRole("button", { name: /The hollow road/ }));
  await app.user.click(panel().getByRole("button", { name: "All notes" }));
  expect(went).toEqual([passage.cfiRange, "back"]);
});

test("what is said in a passage's thread is about the passage, and is in the chat too", async () => {
  await open(`passage:${passage.cfiRange}`);
  const field = panel().getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await app.user.type(field, "Who walks it?{Enter}");
  expect(requests[0]?.message.attachments).toEqual([{ kind: "selection", ...passage }]);
  expect(await panel().findByText("Thoreau walks it.")).toBeDefined();
  expect(await chat().findByText("Thoreau walks it.")).toBeDefined();
  expect(field.value).toBe("");
});

test("a chapter's thread goes on with the chapter, and keeps a draft apart from the chat's", async () => {
  await open("chapter:one.xhtml");
  expect(panel().getByText("Economy")).toBeDefined();
  const field = panel().getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await app.user.type(field, "And the pond?");
  expect(chat().getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe("");
  await app.user.keyboard("{Enter}");
  expect(requests[0]?.message.chapterHref).toBe("one.xhtml");
  expect(await panel().findByText("And the pond?")).toBeDefined();
});
