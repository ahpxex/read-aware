import { expect, test } from "bun:test";
import type { ChatMessage } from "./chat-types";
import {
  conversationNotes,
  exchangeAnswerText,
  noteMessageIds,
  questionPlace,
  replyPassage,
} from "./conversation-notes";

const GATE = "epubcfi(/6/4!/4/2,/1:0,/1:8)";
const POND = "epubcfi(/6/8!/4/6,/1:0,/1:12)";
let clock = 0;
const at = () => `2026-12-22T10:00:${String(clock++).padStart(2, "0")}Z`;

function ask(id: string, content: string, place: { passage?: string; text?: string; chapter?: string } = {}) {
  const message: ChatMessage = { id, role: "user", content, createdAt: at() };
  if (place.chapter) message.chapterHref = place.chapter;
  if (place.passage !== undefined || place.text)
    message.attachments = [
      { kind: "selection", text: place.text ?? "the gate", cfiRange: place.passage ?? null, chapterHref: "ch1.xhtml" },
    ];
  return message;
}
const answer = (id: string, content: string): ChatMessage => ({ id, role: "assistant", content, createdAt: at() });

test("a question carrying a passage belongs to the passage; without one, to the chapter it was asked in", () => {
  expect(questionPlace(ask("q1", "why?", { passage: GATE, chapter: "ch2.xhtml" }))).toEqual({
    kind: "passage",
    cfiRange: GATE,
    text: "the gate",
    chapterHref: "ch1.xhtml",
  });
  expect(questionPlace(ask("q2", "who is she?", { chapter: "ch2.xhtml#s3" }))).toEqual({
    kind: "chapter",
    chapterHref: "ch2.xhtml#s3",
    quote: null,
  });
  // Words the reader could not anchor are quoted on the chapter's note.
  expect(questionPlace(ask("q3", "meaning?", { passage: "", text: "a page of a PDF" }))).toEqual({
    kind: "chapter",
    chapterHref: "ch1.xhtml",
    quote: "a page of a PDF",
  });
  expect(questionPlace(ask("q4", "older question"))).toEqual({ kind: "unplaced", quote: null });
});

test("the questions on one place, with their replies, read as one note in the order they were asked", () => {
  const messages = [
    ask("q1", "What does the gate mean?", { passage: GATE, chapter: "ch1.xhtml" }),
    answer("a1", "It marks the threshold."),
    ask("q2", "Who built the house?", { chapter: "ch1.xhtml" }),
    answer("a2", "Thoreau did."),
    // The passage kept on the composer: a follow-up on the same words.
    ask("q3", "And later in the book?", { passage: GATE, chapter: "ch1.xhtml" }),
    answer("a3", "It returns in winter."),
    answer("a4", "And once more at the end."),
    ask("q4", "What is the pond like?", { passage: POND, chapter: "ch3.xhtml" }),
    ask("q5", "Is that the same house?", { chapter: "ch1.xhtml" }),
    answer("a5", "Yes."),
  ];
  const notes = conversationNotes("walden", messages);
  expect(notes.map((note) => note.key)).toEqual([`passage:${GATE}`, "chapter:ch1.xhtml", `passage:${POND}`]);

  const gate = notes[0]!;
  expect(gate.bookId).toBe("walden");
  expect(gate.exchanges.map((exchange) => exchange.question.id)).toEqual(["q1", "q3"]);
  expect(gate.exchanges[1]!.answers.map((reply) => reply.id)).toEqual(["a3", "a4"]);
  expect(gate.createdAt).toBe(messages[0]!.createdAt);
  expect(gate.updatedAt).toBe(messages[6]!.createdAt);
  expect(noteMessageIds(gate.exchanges)).toEqual(["q1", "a1", "q3", "a3", "a4"]);
  expect(exchangeAnswerText(gate.exchanges[1]!)).toBe("It returns in winter.\n\nAnd once more at the end.");

  // A question still waiting for its answer is in its note already.
  expect(notes[2]!.exchanges[0]!.answers).toEqual([]);
  expect(notes[1]!.exchanges.map((exchange) => exchange.question.id)).toEqual(["q2", "q5"]);
});

test("replies before any question belong to no note", () => {
  expect(conversationNotes("walden", [answer("a0", "Welcome back.")])).toEqual([]);
});

/** A question answering to words of the reply `reply`. */
function answerTo(reply: string, id: string, content: string, place: Parameters<typeof ask>[2] = {}) {
  const message = ask(id, content, place);
  message.attachments = [...(message.attachments ?? []), { kind: "quote", text: "words", messageId: reply }];
  return message;
}

test("a question answering to words of a reply goes on where that reply is, however far back", () => {
  const messages = [
    ask("q1", "What does the gate mean?", { passage: GATE, chapter: "ch1.xhtml" }),
    answer("a1", "It marks the threshold."),
    ask("q2", "Who built the house?", { chapter: "ch1.xhtml" }),
    answer("a2", "Thoreau did."),
    // Asked from another chapter by now, with nothing else to place it.
    answerTo("a1", "q3", "A threshold to what?", { chapter: "ch5.xhtml" }),
    answer("a3", "To a deliberate life."),
    // Answering to an answer that was itself placed by its quote.
    answerTo("a3", "q4", "Deliberate how?", { chapter: "ch5.xhtml" }),
    answer("a4", "By choosing each day."),
    answerTo("a2", "q5", "With his own hands?", { chapter: "ch5.xhtml" }),
    // A passage of its own is what a question asks about, whatever it quotes.
    answerTo("a1", "q6", "Like this?", { passage: POND, chapter: "ch3.xhtml" }),
    // The reply was deleted: the question stands on its own.
    answerTo("gone", "q7", "And this?", { chapter: "ch5.xhtml" }),
  ];
  const threads = Object.fromEntries(
    conversationNotes("walden", messages).map((note) => [note.key, note.exchanges.map((item) => item.question.id)]),
  );
  expect(threads).toEqual({
    [`passage:${GATE}`]: ["q1", "q3", "q4"],
    "chapter:ch1.xhtml": ["q2", "q5"],
    [`passage:${POND}`]: ["q6"],
    "chapter:ch5.xhtml": ["q7"],
  });

  expect(replyPassage(messages, "a1")?.cfiRange).toBe(GATE);
  expect(replyPassage(messages, "a4")?.cfiRange).toBe(GATE);
  expect(replyPassage(messages, "a2")).toBeNull();
  expect(replyPassage(messages, "gone")).toBeNull();
});
