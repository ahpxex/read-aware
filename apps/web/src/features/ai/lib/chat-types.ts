/**
 * Shared types for the per-book AI conversation.
 *
 * ReadAware models AI as one persistent conversation per book (not a thread per
 * selection): "Talk this over" pulls a passage into the ongoing conversation
 * as an attachment rather than opening a new window. These types are the vocab
 * the UI and the response seam (`chat-transport`) agree on; the system/agent
 * persona, retrieval and memory all live behind the seam, not here.
 */

import type { DictionaryEntrySnapshot as DictionaryEntry, Figure } from "@read-aware/core";

/** A speaking role in the conversation. */
export type ChatRole = "user" | "assistant";

/**
 * A passage the reader pulled in via "Talk this over". Carries the quoted
 * text (shown as a chip) plus the location, so a future backend can resolve the
 * exact spot for retrieval or citation.
 */
export interface ChatSelectionAttachment {
  kind: "selection";
  text: string;
  cfiRange: string | null;
  chapterHref: string | null;
}

export interface ChatImageAttachment {
  kind: "image";
  cacheKey: string;
  name: string;
}

/**
 * Words of an earlier reply the reader answers to. The question belongs where
 * that reply does (`conversation-notes`): quoting a reply about a passage goes
 * on with that passage's thread.
 */
export interface ChatQuoteAttachment {
  kind: "quote";
  text: string;
  /** The reply the words are from. */
  messageId: string;
}
export type ChatAttachment = ChatSelectionAttachment | ChatQuoteAttachment | ChatImageAttachment;

/** Live reader viewport sampled when a book-chat message is sent. */
export interface ChatReadingCursor {
  anchor?: string;
  /** Locations of every source document on screen, when a continuous page shows more than one. */
  viewportAnchors?: string[];
  chapter?: string;
  chapterTitle?: string;
  bookProgress?: number;
  chapterProgress?: number;
  location?: { current: number; total: number };
  visibleText?: string;
}

/** A run of visible reply prose (rendered as Markdown). */
export interface ChatTextPart {
  type: "text";
  text: string;
}

/** A run of model reasoning — shown collapsed, never part of `content`. */
export interface ChatThinkingPart {
  type: "thinking";
  text: string;
}

/**
 * How a tool call ended: the tool returned its result, the tool failed, or the
 * turn stopped before the tool could finish. Chat keeps the runtime's vocabulary.
 */
export type ChatToolOutcome = import("@read-aware/agent").ToolStepOutcome;

/**
 * One tool call in the turn. `detail` is a short human-readable argument
 * summary (e.g. the search query) distilled by the transport; the UI maps
 * `tool` to a localized label.
 */
export interface ChatToolPart {
  type: "tool";
  id: string;
  tool: string;
  detail?: string;
  /** Bounded, display-only snapshot of the arguments sent to the tool. */
  input?: string;
  /**
   * Bounded snapshot of the model-visible tool result. A failed call's output
   * is the raw failure the model saw: it stays in the trace data (agent evals
   * read it), and the UI never renders it.
   */
  output?: string;
  /**
   * Persisted in `parts_json`: "error" is a failed call (its spelling predates
   * the runtime's "failed" and stays, as rows hold it). "interrupted" is a call
   * the turn stopped before it finished; rows saved before it existed show such
   * calls as "done". A row loaded with "running" was never settled and reads
   * as "interrupted" (see `settlePart`).
   */
  state: "running" | "done" | "error" | "interrupted";
  /** A failed call's stable error code, when the tool threw one; the UI renders copy for it. */
  errorCode?: string;
}

export interface ChatInteractionOption {
  id: string;
  label: string;
  description?: string;
}

/** Chat presentation keeps the runtime's permission vocabulary. */
export type ChatPermissionAction =
  import("@read-aware/agent").UserPermissionAction | import("@read-aware/agent").RetiredPermissionAction;

export type ChatInteractionRequest = {
  id: string;
  threadKey: string;
} & (
  | ({ kind: "form" } & import("@read-aware/core").InteractionForm)
  | {
      kind: "question";
      question: string;
      options: ChatInteractionOption[];
      allowCustom: boolean;
    }
  | {
      kind: "permission";
      action: ChatPermissionAction;
      subject: string;
      maxChapters?: number;
      onboardingSeeds?: import("@read-aware/core").OnboardingSeed[];
    }
);

export interface ChatInteractionAnswer {
  values?: import("@read-aware/core").InteractionFormValues;
  optionId?: string;
  text?: string;
  cancelled?: boolean;
}

/** A tool call suspended on a choice rendered inline in the transcript. */
export interface ChatInteractionPart {
  type: "interaction";
  id: string;
  request: ChatInteractionRequest;
  state: "pending" | "answered" | "cancelled";
  answer?: ChatInteractionAnswer;
}

/**
 * A shelf book the assistant chose to show as a card. Only a light snapshot is
 * persisted — cover art and live progress hydrate at render time by `bookId`
 * (covers are multi-KB data URLs; embedding them per message would bloat the
 * transcript), with the snapshot as the fallback when the book was removed.
 */
export interface ChatBookReference {
  bookId: string;
  title: string;
  author?: string;
}

/**
 * A word card, self-contained: the full dictionary entry travels with the
 * message so the card renders identically for vocabulary words and live
 * lookups, and survives the word being removed from the vocabulary.
 */
export interface ChatWordReference {
  term: string;
  /** Explanation language (human-readable name) — the vocabulary identity key. */
  language: string;
  entry: DictionaryEntry;
  source: "vocabulary" | "lookup";
}

export type ChatReference =
  | { kind: "books"; books: ChatBookReference[] }
  | { kind: "words"; words: ChatWordReference[] }
  | { kind: "web-images"; images: ChatWebImageReference[] };

export interface ChatWebImageReference {
  url: string;
  thumbnailUrl?: string;
  sourceUrl: string;
  title: string;
  caption: string;
}

/**
 * A stack of reference cards the assistant chose to show (via its present /
 * lookup tools), placed in the timeline where the tool was called — between
 * prose blocks. Contributes nothing to `content`.
 */
export interface ChatReferencePart {
  type: "reference";
  /** Id of the producing tool call — stable render key and dedupe identity. */
  id: string;
  reference: ChatReference;
}

/**
 * A figure in the reply, where the assistant drew it. `text` is the same
 * figure in words: a version of the app from before figures shows it as prose
 * (it renders any part it does not know by its `text`), and `content` carries
 * it for everything that reads a reply as text.
 */
export interface ChatFigurePart {
  type: "figure";
  /** Id of the producing tool call. */
  id: string;
  figure: Figure;
  text: string;
}

export type ChatAssistantPart =
  ChatTextPart | ChatThinkingPart | ChatToolPart | ChatInteractionPart | ChatReferencePart | ChatFigurePart;

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  /** ISO timestamp. */
  createdAt: string;
  /** Passages or local image references attached to a user turn. */
  attachments?: ChatAttachment[];
  /**
   * Where the reader was when asking (a book conversation's user turns): the
   * chapter href a question without a passage belongs to as a note.
   * Absent on global threads and on questions saved before it was recorded.
   */
  chapterHref?: string;
  /**
   * The question an assistant message answers. Another device may have asked
   * in this conversation meanwhile; the two stay together in the merged one.
   * Absent on answers saved before it was recorded.
   */
  questionId?: string;
  /**
   * The assistant turn as an ordered timeline (prose, thinking, tool calls).
   * `content` stays the plain-text reply — the projection older messages,
   * persistence consumers and the agent's own history read. Absent on user
   * messages and on messages persisted before parts existed.
   */
  parts?: ChatAssistantPart[];
  /**
   * Set when the turn that produced this assistant message failed — the
   * transport threw. `content` may hold a partial reply, or be empty when the
   * failure hit before any prose. Failed messages are excluded from the
   * agent's history hydration (see the conversation port).
   */
  error?: string;
  /**
   * Structured code for a recognized failure (see `ai-errors.ts`). The UI
   * renders localized copy and a fix affordance from the code; `error` keeps
   * the raw thrown message as the fallback for unrecognized failures.
   */
  errorCode?: string;
}

/**
 * One request across the seam: the full prior history of this book's
 * conversation plus the new user turn. The transport decides what to do with it
 * (call an agent, retrieve memory, assemble context); the UI stays ignorant of
 * how the reply is produced.
 */
export interface ChatTurnRequest {
  bookId: string;
  bookTitle: string;
  history: ChatMessage[];
  message: ChatMessage;
  /**
   * 线程 scope：缺省为书线程；"global" 是跨书总线程（Context 页），
   * 此时 bookId 为伪 id（见 conversation-port 的 GLOBAL_CONVERSATION_ID）。
   */
  thread?: "book" | "global";
  /**
   * 发送时刻的章节、章内进度与当前可见文本。书线程用 chapter 作会话边界，
   * 其余字段作为只属于本轮的动态阅读上下文。全局线程忽略。
   */
  readingCursor?: ChatReadingCursor | null;
  /**
   * Regenerate：UI 已截断并持久化转录，transport 应丢弃线程内存态，
   * 让本轮从持久转录重建（否则被丢弃的回答仍留在 agent 的上下文里）。
   */
  reset?: boolean;
  /** Resume an interrupted model step when the runtime still has its checkpoint. */
  retry?: boolean;
}

/**
 * Incremental output from the transport.
 * - `text`      — a delta to append to the visible reply.
 * - `thinking`  — a delta of model reasoning (rendered collapsed).
 * - `tool`      — a tool call starting or ending, paired by `id`.
 * - `reference` — a stack of book/word cards the assistant chose to show.
 * - `figure`    — a figure the assistant drew, or a picture of the book it showed.
 * - `status`    — optional human-readable progress fallback.
 *
 * The union stays open: a backend can add richer events (citations, images)
 * later, and the UI's `switch` will simply ignore what it doesn't yet render.
 */
export type ChatStreamChunk =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | {
      type: "tool";
      phase: "start";
      id: string;
      tool: string;
      detail?: string;
      input?: string;
    }
  | { type: "tool"; phase: "update"; id: string; output: string }
  | { type: "tool"; phase: "end"; id: string; outcome: ChatToolOutcome; errorCode?: string; output?: string }
  | { type: "interaction"; phase: "request"; request: ChatInteractionRequest }
  | {
      type: "interaction";
      phase: "response";
      id: string;
      answer: ChatInteractionAnswer;
    }
  | { type: "reference"; id: string; reference: ChatReference }
  | { type: "figure"; id: string; figure: Figure }
  | { type: "status"; status: string };
