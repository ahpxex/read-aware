import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChatMessageItem } from "./ChatMessageItem";

const sentAt = "2026-07-06T09:00:00.000Z";

const meta = {
  title: "Interface/AI/ChatMessageItem",
  component: ChatMessageItem,
  decorators: [
    (Story) => (
      <div className="max-w-md bg-[var(--ra-main-surface-color)] p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ChatMessageItem>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A user turn: the quoted passage chip stacked above the right-aligned message chip. */
export const UserTurnWithAttachment: Story = {
  args: {
    message: {
      id: "u1",
      role: "user",
      content: "What does the author mean by identity-based habits here?",
      createdAt: sentAt,
      attachments: [
        {
          kind: "selection",
          text: "Every action you take is a vote for the type of person you wish to become.",
          cfiRange: "epubcfi(/6/8!/4/2/14,/1:0,/1:75)",
          chapterHref: "chapter-2.xhtml",
        },
      ],
    },
  },
};

/**
 * The last question with no reply after it (the reply was stopped): its
 * actions stay on screen — copy, edit and regenerate. Edit opens the question
 * in place.
 */
export const LatestQuestion: Story = {
  args: {
    message: {
      id: "u2",
      role: "user",
      content: "How does this connect to the two-minute rule?",
      createdAt: sentAt,
    },
    latest: true,
    onRetry: () => {},
    onEdit: () => true,
  },
};

/** Tools and reasoning share one collapsed activity row, with prose after. */
export const SettledAssistantTurn: Story = {
  args: {
    message: {
      id: "a1",
      role: "assistant",
      content:
        "The author's claim is that habits are identity votes: each repetition is small evidence for the person you're becoming.",
      createdAt: sentAt,
      parts: [
        {
          type: "thinking",
          text: "Their highlights cluster around the voting metaphor — start there instead of re-explaining the habit loop.",
        },
        {
          type: "tool",
          id: "t1",
          tool: "search_memory",
          detail: "identity habits",
          input: '{\n  "query": "identity habits"\n}',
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
          type: "text",
          text: "The author's claim is that habits are **identity votes**: each repetition is small evidence for the person you're becoming. Your highlight of the voting metaphor in chapter 2 is the thesis stated directly.",
        },
      ],
    },
  },
};

/** Multiple provider reasoning rounds settle into one expandable thought row. */
export const ConsolidatedToolRoundThinking: Story = {
  args: {
    message: {
      id: "a-thinking-rounds",
      role: "assistant",
      content: "The visible passage supports the clock clue, but not the later reveal.",
      createdAt: sentAt,
      parts: [
        {
          type: "thinking",
          text: "I should stay within the reader's current visible passage.",
        },
        {
          type: "tool",
          id: "t1",
          tool: "get_toc",
          input: "{}",
          output: '{\n  "chapters": 12\n}',
          state: "done",
        },
        {
          type: "thinking",
          text: "I should stay within the reader's current visible passage.",
        },
        {
          type: "text",
          text: "The visible passage supports the **clock clue**, but not the later reveal.",
        },
      ],
    },
  },
};

/** Search rounds, including failures, fold into one row even across prose. */
export const GroupedWebActivity: Story = {
  args: {
    message: {
      id: "web-activity",
      role: "assistant",
      createdAt: sentAt,
      content: "I found the official source. The roof shells share a spherical geometry.",
      parts: [
        {
          type: "tool",
          id: "search",
          tool: "web_search",
          detail: "Sydney Opera House spherical solution",
          state: "done",
          input: '{"query":"Sydney Opera House spherical solution"}',
          output: '{"results":2}',
        },
        { type: "text", text: "I found the official source." },
        {
          type: "tool",
          id: "fetch-1",
          tool: "web_fetch",
          detail: "Archive page",
          state: "error",
          output: '{"error":"Unavailable"}',
        },
        {
          type: "tool",
          id: "fetch-2",
          tool: "web_fetch",
          detail: "The spherical solution",
          state: "done",
          output: '{"text":"The shells share a sphere."}',
        },
        { type: "thinking", text: "The official source explains the shared geometry." },
        { type: "text", text: "The roof shells share a **spherical geometry**." },
      ],
    },
  },
};

/** While a tool runs the activity stays open, showing the live call's arguments; it folds once the answer begins. */
export const RunningWebActivity: Story = {
  args: {
    streaming: true,
    message: {
      id: "web-running",
      role: "assistant",
      createdAt: sentAt,
      content: "",
      parts: [
        { type: "tool", id: "search", tool: "web_search", state: "done", output: '{"results":2}' },
        {
          type: "tool",
          id: "fetch",
          tool: "web_fetch",
          detail: "The spherical solution",
          state: "running",
          input: '{"url":"https://www.sydneyoperahouse.com/"}',
        },
      ],
    },
  },
};

/** A tool waiting for the reader must never hide the permission prompt. */
export const ActivityWithPendingPermission: Story = {
  args: {
    streaming: true,
    message: {
      id: "permission",
      role: "assistant",
      createdAt: sentAt,
      content: "",
      parts: [
        { type: "tool", id: "remove", tool: "delete_book", state: "running", input: '{"bookId":"example"}' },
        {
          type: "interaction",
          id: "confirm",
          state: "pending",
          request: {
            id: "confirm",
            threadKey: "global:example",
            kind: "permission",
            action: "delete-book",
            subject: "Example book",
          },
        },
      ],
    },
  },
};

/** A failed turn (recognized code): the always-visible error card carries retry — no hover regenerate doubling it. */
export const FailedTurn: Story = {
  args: {
    message: {
      id: "a2",
      role: "assistant",
      content: "",
      createdAt: sentAt,
      error: "AI is not configured — add an API key in Settings → AI.",
      errorCode: "ai-not-configured",
    },
    onRetry: () => {},
  },
};
