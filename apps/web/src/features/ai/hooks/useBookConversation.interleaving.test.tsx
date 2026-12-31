/**
 * One book's conversation with everything that can happen to it overlapping:
 * turns, saves the store refuses, deletions from beside the page and undoing
 * them, the reader
 * leaving the book and coming back, another device's messages and deletions
 * merged in, and the agent reading the thread. The steps come in an order
 * fast-check picks.
 *
 * specs/conversation/book-conversation.qnt checks the rules for every order;
 * here the hook, the conversation store and its lifecycle themselves run,
 * over a store that applies what they commit. Every native call waits until
 * the order lets it through, and a broken order shrinks to the fewest steps.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { act } from "react";
import fc from "fast-check";
import { errorCode } from "@read-aware/core";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { emitAppEvent } from "@/platform/app-events";
import { getChatTransport, setChatTransport } from "../lib/chat-transport";
import type { ChatMessage } from "../lib/chat-types";
import type { DeletedConversation } from "@/domain/conversation-control";
import { loadConversation } from "../lib/conversation-store";
import { conversationNoteCommands } from "../lib/observe-conversation-notes";
import { useBookConversation, type BookConversation } from "./useBookConversation";

/** Orders tried. The nightly run raises it. */
const orders = { numRuns: Number(process.env.CONVERSATION_INTERLEAVINGS ?? 200) };

type Row = {
  id: string;
  conversationId: string;
  role: string;
  seq: number;
  content: string;
  createdAt: string;
  attachmentsJson?: string;
  partsJson?: string;
  error?: string;
  errorCode?: string;
  chapterHref?: string;
  questionId?: string;
};
type StoreEvent = { type: string; payload: Record<string, unknown>; createdAt: string };
type Commit = {
  conversationId: string;
  events: StoreEvent[];
  presentation: { id: string; seq: number; partsJson?: string }[];
  errorStubs: Row[];
};

/** `ai_messages` with the rules of `ai_chat_commit` and `apply_event`. */
class Store {
  rows = new Map<string, Row>();
  removed = new Set<string>();
  /** Messages a save appended after their removal was in the log: only undoing it may. */
  revived: string[] = [];

  /** The transcript as `chat.rs` reads it: an answer beside its question, or not at all. */
  read(conversationId: string): Row[] {
    const order = (a: Row, b: Row) =>
      a.seq - b.seq || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
    const saved = [...this.rows.values()].filter((row) => row.conversationId === conversationId).sort(order);
    return saved
      .filter((row) => !row.questionId)
      .flatMap((row) => [row, ...saved.filter((answer) => answer.questionId === row.id)])
      .map((row) => ({ ...row }));
  }

  remove(id: string): void {
    this.rows.delete(id);
    this.removed.add(id);
  }

  commit({ conversationId, events, presentation, errorStubs }: Commit, undoes = false): void {
    for (const event of events) {
      const id = event.payload.messageId as string;
      if (event.type === "aiMessage.removed") this.remove(id);
      if (event.type !== "aiMessage.appended") continue;
      if (undoes) this.removed.delete(id);
      else if (this.removed.has(id)) this.revived.push(event.payload.content as string);
      this.rows.set(id, {
        id,
        conversationId,
        role: event.payload.role as string,
        seq: event.payload.seq as number,
        content: event.payload.content as string,
        createdAt: event.createdAt,
        questionId: event.payload.questionId as string | undefined,
      });
    }
    for (const row of this.read(conversationId)) if (row.error) this.rows.delete(row.id);
    for (const { id, seq, partsJson } of presentation) {
      const row = this.rows.get(id);
      if (row) Object.assign(row, { seq, partsJson });
    }
    for (const stub of errorStubs) if (!this.rows.has(stub.id)) this.rows.set(stub.id, { ...stub });
  }
}

/** A native call the order has not let through yet: what it does, then its reply. */
type Held = { does: ((refused: boolean) => void) | null; replies: () => void };

let app: AppDom;
let store: Store;
let held: Held[];
/** The turn the model is answering. */
let answering: { question: string; end: (outcome: "answer" | "fail") => void } | null;
const original = getChatTransport();

beforeAll(async () => {
  app = await installAppDom();
  // A deletion loads it on first use; loaded beforehand, every run of an order goes the same way.
  await import("../agent/agent-runtime");
  const commits = (undoes: boolean) => (args: Commit) => {
    const reply = Promise.withResolvers<{ appended: number; applied: number }>();
    let refused = false;
    held.push({
      does: (refuse) => {
        refused = refuse;
        if (!refuse) store.commit(args, undoes);
      },
      replies: () =>
        refused
          ? // What the seam gets from a busy database.
            reply.reject({ code: "db/locked", message: "database is locked" })
          : reply.resolve({ appended: args.events.length, applied: args.events.length }),
    });
    return reply.promise;
  };
  app.native
    .answer("library_get_book", ({ id }: { id: string }) => libraryBookRow(id))
    .answer("ai_chat_load", ({ conversationId }: { conversationId: string }) => {
      const reply = Promise.withResolvers<Row[]>();
      let rows: Row[] = [];
      held.push({ does: () => (rows = store.read(conversationId)), replies: () => reply.resolve(rows) });
      return reply.promise;
    })
    .answer("ai_chat_marks", [])
    .answer("ai_chat_commit", commits(false))
    .answer("ai_chat_restore", commits(true));
  setChatTransport({
    async *sendTurn({ message }, signal) {
      const outcome = await new Promise<"answer" | "fail" | "stop">((resolve) => {
        answering = { question: message.content, end: resolve };
        signal?.addEventListener("abort", () => resolve("stop"));
        if (signal?.aborted) resolve("stop");
      });
      answering = null;
      if (outcome === "fail") throw new Error("the model is down");
      if (outcome === "answer") yield { type: "text", text: `About ${message.content}` };
    },
  });
});
afterAll(async () => {
  setChatTransport(original);
  await app.cleanup();
});

const AT = "2026-12-29T09:00:00.000Z";

type Plain =
  "send" | "retry" | "edit" | "stop" | "save again" | "leave or return" | "agent reads" | "peer asks" | "undo";
type Step =
  | { do: Plain }
  | { do: "delete" | "peer deletes"; which: number }
  | { do: "store"; which: number; refuses: boolean }
  | { do: "model"; fails: boolean };

const one = (name: Plain) => fc.constant<Step>({ do: name });
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 6, arbitrary: one("send") },
  { weight: 2, arbitrary: one("retry") },
  { weight: 1, arbitrary: one("edit") },
  { weight: 1, arbitrary: one("stop") },
  { weight: 1, arbitrary: one("save again") },
  { weight: 2, arbitrary: one("leave or return") },
  { weight: 2, arbitrary: one("agent reads") },
  { weight: 2, arbitrary: one("peer asks") },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("delete" as const), which: fc.nat(4) }) },
  { weight: 2, arbitrary: one("undo") },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("peer deletes" as const), which: fc.nat(4) }) },
  {
    weight: 14,
    arbitrary: fc.record({
      do: fc.constant("store" as const),
      which: fc.nat(2),
      refuses: fc.oneof({ weight: 5, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }),
    }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant("model" as const),
      fails: fc.oneof({ weight: 4, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }),
    }),
  },
);

let runs = 0;
/** Everything the steps left on the way has happened. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

async function run(steps: readonly Step[]): Promise<void> {
  const book = `overlap-${++runs}`;
  const elsewhere = `${book}-other`;
  store = new Store();
  held = [];
  answering = null;
  const saved = (id: string, role: string, seq: number, content: string): Row => ({
    id: `${book}-${id}`,
    conversationId: book,
    role,
    seq,
    content,
    createdAt: AT,
  });
  for (const row of [saved("q0", "user", 0, "q0"), saved("a0", "assistant", 1, "About q0")])
    store.rows.set(row.id, row);

  let shown!: BookConversation;
  let open = book;
  function Reader({ bookId }: { bookId: string }) {
    shown = useBookConversation(bookId, "Walden");
    return null;
  }
  const show = (bookId: string) => app.render(<Reader bookId={(open = bookId)} />);
  await show(book);

  /** Words the conversation took, and what the reader or another device wanted gone. */
  const taken: string[] = [];
  const unwanted = new Map<string, string>();
  const unwant = (messages: readonly Pick<ChatMessage, "id" | "content">[]) => {
    for (const { id, content } of messages) unwanted.set(id, content);
  };
  /** Every message that was on screen: it stays there until someone wants it, or its question, gone. */
  const seen = new Map<string, ChatMessage>();
  /** What the reader was told is deleted, and why a deletion failed. */
  const deleted = new Set<string>();
  const failures: string[] = [];
  const fails = (error: unknown) => failures.push(errorCode(error) ?? "unknown");
  /** The last deletion, while its notice offers to undo it. */
  let undoable: DeletedConversation | null = null;
  let asked = 0;

  const letThrough = (which: number, refuses: boolean) => {
    const call = held[which % Math.max(held.length, 1)];
    if (!call) return;
    if (call.does) {
      call.does(refuses);
      call.does = null;
    } else {
      held.splice(held.indexOf(call), 1);
      call.replies();
    }
  };
  const lastQuestion = () => shown.messages.findLastIndex((message) => message.role === "user");

  const retry = () => {
    const replaced = shown.messages.slice(lastQuestion() + 1);
    if (shown.retry()) unwant(replaced);
  };

  const take = (step: Step): void => {
    if (step.do === "store") return letThrough(step.which, step.refuses);
    if (step.do === "model") return answering?.end(step.fails ? "fail" : "answer");
    if (step.do === "peer asks") {
      const id = `${book}-peer${++asked}`;
      const seq = Math.max(-1, ...store.read(book).map((row) => row.seq)) + 1;
      store.rows.set(id, { ...saved(id, "user", seq, `peer${asked}`), id });
      taken.push(`peer${asked}`);
      return emitAppEvent("conversations-changed", {}, "system");
    }
    if (step.do === "peer deletes") {
      // The other device deletes a question with the answers it has.
      const saved = store.read(book).filter((row) => !row.error);
      const questions = saved.flatMap((row, index) => (row.role === "user" ? [index] : []));
      const at = questions[step.which % Math.max(questions.length, 1)];
      if (at === undefined) return;
      const next = saved.findIndex((row, index) => index > at && row.role === "user");
      const exchange = saved.slice(at, next < 0 ? undefined : next);
      unwant(exchange);
      for (const row of exchange) store.remove(row.id);
      return emitAppEvent("conversations-changed", {}, "system");
    }
    if (step.do === "agent reads") return void loadConversation(book);
    // The rest is done on the open book's screen.
    if (open !== book) return;
    if (step.do === "send") {
      const text = `q${++asked}`;
      if (shown.send(text)) taken.push(text);
    } else if (step.do === "retry") retry();
    else if (step.do === "edit") {
      const question = shown.messages[lastQuestion()];
      if (!question) return;
      const replaced = shown.messages.slice(lastQuestion());
      const text = `e${++asked}`;
      if (shown.edit(question.id, text)) {
        unwant(replaced);
        taken.push(text);
      }
    } else if (step.do === "delete") {
      const questions = shown.messages.flatMap((message, index) => (message.role === "user" ? [index] : []));
      const at = questions[step.which % Math.max(questions.length, 1)];
      // The question being answered has no Delete.
      if (at === undefined || (shown.isStreaming && at === questions.at(-1))) return;
      const next = shown.messages.findIndex((message, index) => index > at && message.role === "user");
      const exchange = shown.messages.slice(at, next < 0 ? undefined : next);
      unwant(exchange);
      const ids = exchange.map((message) => message.id);
      void conversationNoteCommands("user")
        .removeMessages(book, ids)
        .then((done) => {
          undoable = done.deleted;
          for (const id of ids) deleted.add(id);
        }, fails);
    } else if (step.do === "undo") {
      if (!undoable) return;
      const back = [...undoable.messages.removed];
      void conversationNoteCommands("user")
        .restoreMessages(undoable)
        .then(() => {
          // What another device had deleted already stays deleted.
          for (const id of back) {
            if (!store.rows.has(id)) continue;
            unwanted.delete(id);
            deleted.delete(id);
            seen.delete(id);
          }
        }, fails);
      undoable = null;
    } else if (step.do === "stop") shown.stop();
    else if (step.do === "save again") shown.retrySave();
  };

  const check = () => {
    if (open !== book) {
      expect(shown.messages).toEqual([]);
      return;
    }
    if (!shown.isLoading) {
      const onScreen = new Set(shown.messages.map((message) => message.id));
      const vanished = [...seen.values()].filter(
        ({ id, questionId }) => !onScreen.has(id) && !unwanted.has(id) && !unwanted.has(questionId ?? ""),
      );
      expect(vanished.map((message) => message.content)).toEqual([]);
      // A failed turn's row goes when its question is asked again.
      for (const message of shown.messages) if (!message.error) seen.set(message.id, message);
    }
    // The question being answered is on screen while it is.
    if (shown.isStreaming && !shown.isLoading && answering)
      expect(shown.messages.findLast((message) => message.role === "user")?.content).toBe(answering.question);
  };

  for (const step of steps) {
    if (step.do === "leave or return") await show(open === book ? elsewhere : book);
    else
      await act(async () => {
        take(step);
        await settle();
      });
    check();
  }

  // Then the store and the model work again, and the reader saves what was not.
  if (open !== book) await show(book);
  for (let round = 0; ; round++) {
    if (round > 300) throw new Error("the conversation does not come to rest");
    let moved = true;
    await act(async () => {
      if (held.length) letThrough(0, false);
      else if (answering) answering.end("answer");
      else if (shown.saveFailure) shown.retrySave();
      // A turn that failed is asked again from its own row.
      else if (shown.messages.at(-1)?.error) retry();
      else moved = false;
      await settle();
    });
    check();
    if (!moved) break;
  }

  const rows = store.read(book);
  // Only what someone wanted gone is gone, and it stays so.
  expect([...store.removed].filter((id) => !unwanted.has(id))).toEqual([]);
  expect(store.revived).toEqual([]);
  expect(rows.filter((row) => deleted.has(row.id)).map((row) => row.content)).toEqual([]);
  // A deletion, or undoing one, fails only when the store refuses it.
  expect(failures.filter((code) => code !== "db/locked")).toEqual([]);
  // Everything said is there.
  const wantedGone = new Set(unwanted.values());
  const kept = new Set(rows.map((row) => row.content));
  expect(taken.filter((text) => !kept.has(text) && !wantedGone.has(text))).toEqual([]);
  // Every answer is under its question, whatever was asked elsewhere meanwhile.
  const misplaced = shown.messages.filter(
    (message, index) =>
      message.role === "assistant" &&
      !message.error &&
      message.content !==
        `About ${shown.messages.findLast((other, at) => at < index && other.role === "user")?.content}`,
  );
  expect(misplaced.map((message) => message.content)).toEqual([]);
  // And the screen shows what is stored, with nothing under way.
  expect(shown.isLoading).toBe(false);
  expect(shown.isStreaming).toBe(false);
  expect(shown.messages.map((message) => message.id)).toEqual(rows.map((row) => row.id));
}

const passes: Step = { do: "store", which: 0, refuses: false };
const refused: Step = { do: "store", which: 0, refuses: true };
const answer: Step = { do: "model", fails: false };
/** Orders that broke it once, tried every time. */
const broke: [Step[]][] = [
  // Regenerate, whose save is refused, stopped before it said anything: the old answer was left in the store.
  [[passes, passes, { do: "retry" }, refused, { do: "stop" }, passes]],
  // Another device's message comes in while an answer is written, and the agent reads the thread.
  [
    [
      passes,
      passes,
      { do: "send" },
      passes,
      passes,
      { do: "peer asks" },
      { do: "agent reads" },
      passes,
      passes,
      answer,
    ],
  ],
  // The question of the answer under way is deleted on another device.
  [[passes, passes, { do: "retry" }, passes, passes, { do: "peer deletes", which: 0 }, answer]],
  // Asked twice while the last answer is being saved, then away and back.
  [
    [
      ...[passes, passes, { do: "send" } as const, passes, passes, answer, { do: "send" } as const],
      ...[{ do: "send" } as const, { do: "leave or return" } as const, { do: "leave or return" } as const, passes],
    ],
  ],
  // Retry pressed twice before the last save has settled.
  [[passes, passes, { do: "send" }, passes, passes, answer, { do: "retry" }, { do: "retry" }, passes, passes]],
  // A question whose deletion is under way is edited: the new words were dropped with the old.
  [
    [
      ...[passes, passes, { do: "edit" } as const, refused, refused, refused, { do: "delete", which: 0 } as const],
      ...[passes, { do: "save again" } as const, { do: "edit" } as const, answer, passes, { do: "send" } as const],
    ],
  ],
];

test("whatever overlaps, nothing said is lost, nothing deleted comes back unless that is undone, and the screen shows what is stored", async () => {
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 4, maxLength: 40 }), run), {
    ...orders,
    examples: broke,
  });
});
