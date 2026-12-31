import { describe, expect, test } from "bun:test";
import { appendStreamChunk, finalizeParts, partsText, settlePart, toolTraceText } from "./chat-stream";
import type { ChatAssistantPart, ChatInteractionRequest } from "./chat-types";

const question: ChatInteractionRequest = {
  id: "global:thread-1:call-1",
  threadKey: "global:thread-1",
  kind: "question",
  question: "Which direction?",
  options: [
    { id: "summary", label: "Summarize" },
    { id: "compare", label: "Compare" },
  ],
  allowCustom: true,
};

describe("chat interaction stream assembly", () => {
  test("structured answers survive timeline assembly and JSON persistence", () => {
    let parts = appendStreamChunk([], {
      type: "interaction",
      phase: "request",
      request: {
        id: "f",
        threadKey: "global:t",
        kind: "form",
        title: "Plan",
        fields: [{ id: "minutes", kind: "number", label: "Minutes" }],
      },
    });
    parts = appendStreamChunk(parts, {
      type: "interaction",
      phase: "response",
      id: "f",
      answer: { values: { minutes: 20 } },
    });
    expect(JSON.parse(JSON.stringify(finalizeParts(parts)))).toMatchObject([
      { type: "interaction", state: "answered", request: { kind: "form" }, answer: { values: { minutes: 20 } } },
    ]);
  });
  test("pairs request and response into one persistent timeline part", () => {
    let parts: ChatAssistantPart[] = [];
    parts = appendStreamChunk(parts, {
      type: "interaction",
      phase: "request",
      request: question,
    });
    parts = appendStreamChunk(parts, {
      type: "interaction",
      phase: "request",
      request: question,
    });
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ type: "interaction", state: "pending" });

    parts = appendStreamChunk(parts, {
      type: "interaction",
      phase: "response",
      id: question.id,
      answer: { optionId: "compare", text: "Compare" },
    });
    expect(parts[0]).toMatchObject({
      type: "interaction",
      state: "answered",
      answer: { optionId: "compare", text: "Compare" },
    });
    expect(partsText(parts)).toBe("");
  });

  test("settles an abandoned pending prompt as cancelled", () => {
    const parts = appendStreamChunk([], {
      type: "interaction",
      phase: "request",
      request: question,
    });
    expect(finalizeParts(parts)[0]).toMatchObject({
      type: "interaction",
      state: "cancelled",
      answer: { cancelled: true },
    });
  });
});

describe("tool trace assembly", () => {
  test("persists bounded input and output on the same tool part", () => {
    let parts: ChatAssistantPart[] = [];
    parts = appendStreamChunk(parts, {
      type: "tool",
      phase: "start",
      id: "call-1",
      tool: "get_settings",
      input: '{\n  "section": "reading"\n}',
    });
    parts = appendStreamChunk(parts, {
      type: "tool",
      phase: "update",
      id: "call-1",
      output: "Reading the current override…",
    });
    expect(parts[0]).toMatchObject({ state: "running", output: "Reading the current override…" });

    parts = appendStreamChunk(parts, {
      type: "tool",
      phase: "end",
      id: "call-1",
      outcome: "done",
      output: '{\n  "fontSize": "large"\n}',
    });

    expect(parts).toEqual([
      {
        type: "tool",
        id: "call-1",
        tool: "get_settings",
        detail: undefined,
        input: '{\n  "section": "reading"\n}',
        output: '{\n  "fontSize": "large"\n}',
        state: "done",
      },
    ]);
    expect(finalizeParts(parts)).toEqual(parts);
  });

  const started = (): ChatAssistantPart[] => {
    let parts = appendStreamChunk([], { type: "tool", phase: "start", id: "call-1", tool: "web_fetch", input: "{}" });
    parts = appendStreamChunk(parts, { type: "tool", phase: "update", id: "call-1", output: "First page read" });
    return parts;
  };

  test("a failed call keeps its code and settles as failed", () => {
    const parts = appendStreamChunk(started(), {
      type: "tool",
      phase: "end",
      id: "call-1",
      outcome: "failed",
      errorCode: "search/timeout",
      output: "fetch timed out after 20000ms",
    });
    expect(parts[0]).toMatchObject({ state: "error", errorCode: "search/timeout" });
    expect(finalizeParts(parts)).toEqual(parts);
  });

  test("an interrupted call keeps what it streamed, not the abort's text", () => {
    const parts = appendStreamChunk(started(), {
      type: "tool",
      phase: "end",
      id: "call-1",
      outcome: "interrupted",
      output: "Operation aborted",
    });
    expect(parts[0]).toMatchObject({ state: "interrupted", output: "First page read" });
    expect(parts[0]).not.toHaveProperty("errorCode");
  });

  test("a call still running when the turn ends settles as interrupted, not done", () => {
    expect(finalizeParts(started())[0]).toMatchObject({
      type: "tool",
      state: "interrupted",
      output: "First page read",
    });
    // A row saved with a call still running reads the same way.
    expect(settlePart({ type: "tool", id: "call-2", tool: "web_fetch", state: "running" })).toMatchObject({
      state: "interrupted",
    });
    expect(settlePart({ type: "tool", id: "call-3", tool: "web_fetch", state: "done" })).toMatchObject({
      state: "done",
    });
  });

  test("pretty-prints JSON results and caps oversized trace content", () => {
    expect(toolTraceText('{"updated":true}')).toBe('{\n  "updated": true\n}');
    const oversized = toolTraceText("x".repeat(9_000));
    expect(oversized?.length).toBeLessThan(9_000);
    expect(oversized?.endsWith("\n…")).toBe(true);
  });
});

describe("thinking stream assembly", () => {
  test("keeps each reasoning run in place while streaming and settles them into one without repeats", () => {
    let parts: ChatAssistantPart[] = [];
    parts = appendStreamChunk(parts, { type: "thinking", text: "I should inspect the chapter." });
    parts = appendStreamChunk(parts, {
      type: "tool",
      phase: "start",
      id: "call-1",
      tool: "read_chapter",
    });
    parts = appendStreamChunk(parts, {
      type: "tool",
      phase: "end",
      id: "call-1",
      outcome: "done",
    });
    parts = appendStreamChunk(parts, { type: "thinking", text: "I should inspect the chapter." });

    // Nothing moves once streamed: the first run keeps its place before the call.
    expect(parts.map((part) => part.type)).toEqual(["thinking", "tool", "thinking"]);

    const settled = finalizeParts(parts);
    const thought = settled.find((part) => part.type === "thinking");
    expect(thought?.type === "thinking" ? thought.text : "").toBe("I should inspect the chapter.");
  });
});

test("image references keep caption and source across streaming and persisted history without duplicate cards", () => {
  const reference = {
    kind: "web-images" as const,
    images: [
      {
        url: "https://images.example.org/roof.png",
        sourceUrl: "https://museum.example.org/roof",
        title: "Roof",
        caption: "Roof cross-section",
      },
    ],
  };
  let parts = appendStreamChunk([], { type: "reference", id: "image-ref", reference });
  parts = appendStreamChunk(parts, { type: "reference", id: "image-ref", reference });
  expect(JSON.parse(JSON.stringify(finalizeParts(parts)))).toMatchObject([
    { type: "reference", id: "image-ref", reference },
  ]);
  expect(parts).toHaveLength(1);
});

describe("one card per item in a reply", () => {
  const word = (term: string, language = "English") => ({
    term,
    language,
    entry: { headword: term, senses: [{ partOfSpeech: "noun", definition: "listless weariness", examples: [] }] },
    source: "lookup" as const,
  });

  test("a second lookup of the same word, in any case, adds no second card", () => {
    let parts = appendStreamChunk([], {
      type: "reference",
      id: "lookup-1",
      reference: { kind: "words", words: [word("Ennui")] },
    });
    parts = appendStreamChunk(parts, {
      type: "reference",
      id: "lookup-2",
      reference: { kind: "words", words: [word("ennui")] },
    });
    expect(parts).toHaveLength(1);
    // The same word explained in another language is another card.
    parts = appendStreamChunk(parts, {
      type: "reference",
      id: "lookup-3",
      reference: { kind: "words", words: [word("ennui", "French")] },
    });
    expect(parts).toHaveLength(2);
  });

  test("a book presented again later in the turn keeps only its first card; new books in that stack stay", () => {
    let parts = appendStreamChunk([], {
      type: "reference",
      id: "present-1",
      reference: { kind: "books", books: [{ bookId: "b1", title: "Refactoring" }] },
    });
    parts = appendStreamChunk(parts, { type: "text", text: "And alongside it:" });
    parts = appendStreamChunk(parts, {
      type: "reference",
      id: "present-2",
      reference: {
        kind: "books",
        books: [
          { bookId: "b1", title: "Refactoring" },
          { bookId: "b2", title: "Working Effectively with Legacy Code" },
        ],
      },
    });
    expect(parts.filter((part) => part.type === "reference").map((part) => part.reference)).toEqual([
      { kind: "books", books: [{ bookId: "b1", title: "Refactoring" }] },
      { kind: "books", books: [{ bookId: "b2", title: "Working Effectively with Legacy Code" }] },
    ]);
    // A stack holding only books already shown appends nothing.
    const before = parts;
    parts = appendStreamChunk(parts, {
      type: "reference",
      id: "present-3",
      reference: { kind: "books", books: [{ bookId: "b2", title: "Working Effectively with Legacy Code" }] },
    });
    expect(parts).toBe(before);
  });
});

test("a figure keeps its place in the reply, once, and is in the reply's text in words", () => {
  const figure = {
    kind: "timeline" as const,
    title: "Three days",
    events: [
      { when: "Day 1", text: "The family meets" },
      { when: "Day 2", text: "Ivan tells his poem", detail: "Zossima dies that night" },
      { when: "Day 3", text: "Fyodor is killed" },
    ],
  };
  let parts = appendStreamChunk([], { type: "text", text: "It happens fast:" });
  for (let times = 0; times < 2; times++) parts = appendStreamChunk(parts, { type: "figure", id: "call-1", figure });
  parts = finalizeParts(appendStreamChunk(parts, { type: "text", text: "The trial comes later." }));
  expect(parts.map((part) => part.type)).toEqual(["text", "figure", "text"]);
  const saved = JSON.parse(JSON.stringify(parts)) as ChatAssistantPart[];
  expect(saved[1]).toMatchObject({ type: "figure", figure });
  // A version of the app from before figures renders a part it does not know by its `text`.
  const inWords =
    "**Three days**\n\n- Day 1: The family meets\n- Day 2: Ivan tells his poem (Zossima dies that night)\n- Day 3: Fyodor is killed";
  expect(saved[1]).toMatchObject({ text: inWords });
  expect(partsText(saved)).toBe(`It happens fast:\n\n${inWords}\n\nThe trial comes later.`);
});
