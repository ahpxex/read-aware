import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@read-aware/ui";
import { appendStreamChunk, finalizeParts, partsText } from "../lib/chat-stream";
import type { AnswerMarks } from "../hooks/useAnswerMarks";
import type { ChatAssistantPart, ChatMessage, ChatStreamChunk } from "../lib/chat-types";
import type { AnswerMark } from "../lib/conversation-store";
import { ChatTranscript } from "./ChatTranscript";

const askedAt = "2026-07-06T09:00:00.000Z";

const userTurn: ChatMessage = {
  id: "u1",
  role: "user",
  content: "What do you remember about me, and how does it connect to this book?",
  createdAt: askedAt,
};

/** A full assistant turn: thinking → tool trace → Markdown with code + table. */
const richParts: ChatAssistantPart[] = [
  {
    type: "thinking",
    text: "The reader is asking about their profile. I should check long-term memory first, then their highlights, before answering from context.",
  },
  {
    type: "tool",
    id: "t1",
    tool: "search_memory",
    detail: "reading goals",
    input: '{\n  "query": "reading goals"\n}',
    output: '{\n  "memories": []\n}',
    state: "done",
  },
  {
    type: "tool",
    id: "t2",
    tool: "get_annotations",
    input: "{}",
    output: '{\n  "annotations": []\n}',
    state: "done",
  },
  {
    type: "tool",
    id: "t3",
    tool: "search_book_text",
    detail: "deliberate practice",
    input: '{\n  "queries": ["deliberate practice"]\n}',
    output: "Search failed.",
    state: "error",
  },
  { type: "text", text: "Two books on your shelf circle the same argument:" },
  {
    type: "reference",
    id: "r1",
    reference: {
      kind: "books",
      books: [
        { bookId: "b1", title: "Atomic Habits", author: "James Clear" },
        { bookId: "b2", title: "Peak", author: "Anders Ericsson" },
      ],
    },
  },
  {
    type: "text",
    text: [
      "Here's what I know so far — and where it touches this book:",
      "",
      "| Memory | Source | Relevance |",
      "| --- | --- | --- |",
      "| You prefer primary sources | stated directly | High |",
      "| Reading toward a thesis on habit | recurring theme | High |",
      "| Skeptical of pop-science framing | inferred | Medium |",
      "",
      "The chapter you're in models its argument almost like a routine:",
      "",
      "```python",
      "def build_habit(cue, response):",
      "    reward = evaluate(response)",
      "    return reinforce(cue, response, reward)",
      "```",
      "",
      "Inline references like `reinforce()` map back to the case studies in chapter 3. Want me to pull the passages where the author tests this loop against the *deliberate practice* literature?",
    ].join("\n"),
  },
];

const conversation: ChatMessage[] = [
  userTurn,
  {
    id: "a1",
    role: "assistant",
    content: "Here's what I know so far — and where it touches this book…",
    createdAt: askedAt,
    parts: richParts,
  },
];

const meta = {
  title: "Interface/AI/ChatTranscript",
  component: ChatTranscript,
  parameters: { layout: "fullscreen" },
  args: {
    messages: conversation,
    isLoading: false,
    isStreaming: false,
    streamingParts: [],
    streamingId: null,
    status: null,
  },
  decorators: [
    (Story) => (
      <div className="flex h-[36rem] flex-col bg-fill">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ChatTranscript>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * A settled turn: collapsed thinking, the tool trace (one failed), rich
 * Markdown. The reply's actions (copy, regenerate) stay on screen; the
 * question's (copy, edit) appear on hover, and edit opens it in place.
 */
export const Conversation: Story = {
  args: {
    onRetry: () => {},
    onEdit: () => true,
  },
};

/** Before the first event of the reply: the transcript-level thinking row. */
export const WaitingForFirstToken: Story = {
  args: {
    messages: [userTurn],
    isStreaming: true,
  },
};

/** Mid-turn: the thought's tail streams live under the activity header
    (bottom-anchored, fading out at the top once it overflows). */
export const StreamingThinking: Story = {
  args: {
    messages: [userTurn],
    isStreaming: true,
    streamingId: "reply",
    streamingParts: [
      {
        type: "thinking",
        text: [
          "Let me look at what I already know about this reader before answering.",
          "They prefer primary sources and are reading toward a thesis on habit formation, so the answer should lean on the book's own case studies rather than secondary summaries.",
          "I should check their highlights first — if they marked the deliberate-practice passage, that's the thread to pull on.",
        ].join(" "),
      },
    ],
  },
};

/** Mid-turn: a tool call is running after some prose already landed. */
export const StreamingToolStep: Story = {
  args: {
    messages: [userTurn],
    isStreaming: true,
    streamingId: "reply",
    streamingParts: [
      { type: "text", text: "Let me check your highlights before answering." },
      { type: "tool", id: "t1", tool: "search_memory", detail: "reading goals", state: "done" },
      { type: "tool", id: "t2", tool: "get_annotations", input: "{}", state: "running" },
    ],
  },
};

/** Between rounds: every tool settled, next model response not started — the
    thinking row keeps the turn visibly alive. */
export const AwaitingNextRound: Story = {
  args: {
    messages: [userTurn],
    isStreaming: true,
    streamingId: "reply",
    streamingParts: [
      { type: "tool", id: "t1", tool: "search_memory", detail: "reading goals", state: "done" },
      { type: "tool", id: "t2", tool: "get_annotations", state: "done" },
    ],
  },
};

/** A failed turn with a partial reply: inline error row + retry on the message. */
export const FailedTurnPartialReply: Story = {
  args: {
    messages: [
      userTurn,
      {
        id: "a1",
        role: "assistant",
        content: "Here's what I know so far — before the connection dropped mid-",
        createdAt: askedAt,
        parts: [
          { type: "tool", id: "t1", tool: "search_memory", detail: "reading goals", state: "done" },
          { type: "text", text: "Here's what I know so far — before the connection dropped mid-" },
        ],
        error: "network error: connection reset",
      },
    ],
    onRetry: () => {},
  },
};

/** A failure before any prose with a recognized code (no API key): the stub
 *  renders localized copy plus the "open settings" fix instead of the raw
 *  thrown message. */
export const FailedBeforeFirstToken: Story = {
  args: {
    messages: [
      userTurn,
      {
        id: "a1",
        role: "assistant",
        content: "",
        createdAt: askedAt,
        error: "AI is not configured — add an API key in Settings → AI.",
        errorCode: "ai-not-configured",
      },
    ],
    onRetry: () => {},
  },
};

/** The conversation could not be read: an error in its place, with a retry
 *  when trying again may help — never an empty conversation or a spinner. */
export const LoadFailed: Story = {
  args: {
    messages: [],
    isLoading: true,
    loadFailure: { body: "ReadAware is busy with your library. Try again in a moment.", retryable: true },
    onRetryLoad: () => {},
  },
};

/** The store refused the reply: it stays on screen, marked as not saved, with
 *  a retry that saves it again. */
export const SaveFailed: Story = {
  args: {
    messages: [
      userTurn,
      {
        id: "a1",
        role: "assistant",
        content: "Two books on your shelf circle the same argument.",
        createdAt: askedAt,
      },
    ],
    saveFailure: { body: "ReadAware is busy with your library. Try again in a moment.", retryable: true },
    onRetrySave: () => {},
    onRetry: () => {},
  },
};

/** Legacy message shape (content only, no parts) still renders as plain Markdown. */
export const LegacyContentOnly: Story = {
  args: {
    messages: [
      userTurn,
      {
        id: "a1",
        role: "assistant",
        content:
          "Messages saved before the part timeline existed render exactly as before — **plain Markdown** from `content`.",
        createdAt: askedAt,
      },
    ],
  },
};

const marksOf = (byMessage: [string, AnswerMark[]][]): AnswerMarks => ({
  byMessage: new Map(byMessage),
  loadFailure: null,
  retryLoad: () => {},
  mark: () => {},
  recolor: () => {},
  unmark: () => {},
});

const markedPassage = {
  kind: "selection" as const,
  text: "You do not rise to the level of your goals. You fall to the level of your systems.",
  cfiRange: "epubcfi(/6/8!/4/2/16,/1:0,/1:83)",
  chapterHref: "chapter-1.xhtml",
};

/**
 * The reader's marks on a reply, and a follow-up on the same passage: the
 * marked words wear the mark's color, as a wash or a rule (pressing one offers
 * the reader's mark menu, selecting other words its selection bar), the second
 * question does not quote the passage again, and shows the words it answers to.
 */
export const MarkedReplies: Story = {
  args: {
    messages: [
      { id: "u1", role: "user", content: "What does he mean here?", attachments: [markedPassage], createdAt: askedAt },
      {
        id: "a1",
        role: "assistant",
        content:
          "Goals set the direction, but **systems** decide the outcome: the daily processes you repeat are what you actually fall back on under pressure.",
        createdAt: askedAt,
      },
      {
        id: "u2",
        role: "user",
        content: "Is that true for teams too?",
        attachments: [
          markedPassage,
          { kind: "quote", text: "what you actually fall back on under pressure", messageId: "a1" },
        ],
        createdAt: askedAt,
      },
      {
        id: "a2",
        role: "assistant",
        content: "Yes. A team's rituals and review habits outlast any one quarter's targets.",
        createdAt: askedAt,
      },
    ],
    marks: marksOf([
      [
        "a1",
        [
          {
            id: "m1",
            conversationId: "atomic-habits",
            messageId: "a1",
            quote: "the daily processes you repeat",
            prefix: "systems decide the outcome: ",
            suffix: " are what you actually fall back on",
            start: 60,
            color: "yellow" as const,
            style: "highlight" as const,
            createdAt: askedAt,
          },
        ],
      ],
      [
        "a2",
        [
          {
            id: "m2",
            conversationId: "atomic-habits",
            messageId: "a2",
            quote: "rituals and review habits",
            prefix: "Yes. A team's ",
            suffix: " outlast any one quarter's targets.",
            start: 14,
            color: "green" as const,
            style: "underline" as const,
            createdAt: askedAt,
          },
        ],
      ],
    ]),
    onQuote: () => {},
    book: { id: "atomic-habits", title: "Atomic Habits" },
  },
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A real agent's rhythm, recorded from a Gemini turn: a paragraph of reasoning,
 * three calls that each finish in tens of milliseconds, another round, one slow
 * call, then the answer arriving in large bursts.
 */
async function* replayTurn(): AsyncGenerator<ChatStreamChunk> {
  async function* words(type: "thinking" | "text", text: string, gap: number) {
    for (const word of text.match(/\s+|\S+/g) ?? []) {
      yield { type, text: word } as ChatStreamChunk;
      await wait(gap);
    }
  }
  async function* call(id: string, tool: string, detail: string | undefined, ms: number) {
    const input = JSON.stringify({ queries: [detail ?? "chapter"] }, null, 2);
    yield { type: "tool", phase: "start", id, tool, detail, input } as ChatStreamChunk;
    await wait(ms);
    yield { type: "tool", phase: "end", id, outcome: "done", output: '{\n  "ok": true\n}' } as ChatStreamChunk;
  }
  await wait(900);
  yield* words(
    "thinking",
    "**Investigating the connection**\n\nI am diving straight into the text now, querying the book to pinpoint the exact moment of the first encounter and tracing it back to its roots in the narrative.",
    22,
  );
  yield* call("t1", "search_book_text", "first meeting", 40);
  yield* call("t2", "read_chapter", undefined, 60);
  yield* call("t3", "search_book_text", "kissed her hand", 30);
  await wait(1100);
  yield* words(
    "thinking",
    "**Uncovering crucial evidence**\n\nI just spotted the exact reference in chapter 27. Now I am cross-referencing it with chapter 47 to assemble a precise picture.",
    22,
  );
  yield* call("t4", "read_chapter", "#27", 50);
  yield* call("t5", "search_book_text", "Rakitin", 1900);
  await wait(800);
  yield* words("thinking", "**Synthesizing**\n\nDistilling the analysis into a concise summary.", 22);
  await wait(400);
  const answer = [
    "They met properly only once, earlier in the book, at **Katerina Ivanovna's house**.",
    "",
    "1. **How it happened:** Alyosha carried his brother's message and found her hidden behind the curtain.",
    "2. **The scene:** she kissed Katerina's hand, then refused at the last moment.",
    "3. **On the way out** she teased Alyosha directly.",
    "",
    "Add to that her long acquaintance with the family, and it is no surprise she recognised him at once.",
  ].join("\n");
  for (let index = 0; index < answer.length; index += 70) {
    yield { type: "text", text: answer.slice(index, index + 70) };
    await wait(index % 210 === 0 ? 320 : 90);
  }
}

function LiveReplayDemo() {
  const [run, setRun] = useState(0);
  const [parts, setParts] = useState<ChatAssistantPart[]>([]);
  const [streaming, setStreaming] = useState(true);
  const question: ChatMessage = { ...userTurn, id: `u-${run}`, content: "So how did she know Alyosha?" };

  useEffect(() => {
    let cancelled = false;
    setParts([]);
    setStreaming(true);
    void (async () => {
      for await (const chunk of replayTurn()) {
        if (cancelled) return;
        setParts((current) => appendStreamChunk(current, chunk));
      }
      if (!cancelled) setStreaming(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [run]);

  const settled = finalizeParts(parts);
  const messages: ChatMessage[] = streaming
    ? [question]
    : [
        question,
        { id: `a-${run}`, role: "assistant", content: partsText(settled), createdAt: askedAt, parts: settled },
      ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 justify-end border-b border-border px-4 py-2">
        <Button variant="outline" size="sm" onClick={() => setRun((value) => value + 1)}>
          Replay
        </Button>
      </div>
      <ChatTranscript
        messages={messages}
        isLoading={false}
        isStreaming={streaming}
        streamingParts={streaming ? parts : []}
        streamingId={streaming ? "reply" : null}
        status={null}
      />
    </div>
  );
}

/** The whole turn, live: watch the activity group grow in place, fast calls
    tick past without flashing their traces, and the group glide shut when the
    answer begins. Replay restarts it. */
export const LiveReplay: Story = {
  render: () => <LiveReplayDemo />,
};
