import { actorFromEvent, actorOrigin, causalActor, stampEventCause, type DomainActor } from "@/platform/domain-actor";
import {
  AppError,
  GLOBAL_CONVERSATION_ID,
  isGlobalConversationId,
  type HighlightColor,
  type HighlightStyle,
} from "@read-aware/core";
import { emitAppEvent } from "@/platform/app-events";
import { runDomainWrite } from "@/platform/domain-write-gate";
import { invoke } from "@/platform/ipc";
import { isTauri } from "@/platform/environment";
import { commitDomainEventBatch, type CommitReport, type DomainEventDraft } from "@/platform/domain-events";
import { createLogger } from "@/platform/logger";
import { settlePart } from "./chat-stream";
import type { ChatAssistantPart, ChatAttachment, ChatMessage } from "./chat-types";
import { liveTurns } from "./live-turns";

const log = createLogger("conversation-store");

/**
 * Local persistence for the per-book conversation.
 *
 * Desktop (the product): SQLite `ai_conversations` / `ai_messages`
 * (storage.rs migration v6) — one row per message, tombstoned clear.
 * This store is the ONE transcript writer: the chat surface saves through it,
 * and the agent runtime only reads (ConversationPort in @read-aware/agent).
 * Saves derive the conversation domain events by diffing against the
 * last-known persisted transcript: `aiConversation.started` on the empty →
 * non-empty transition, `aiMessage.appended` per committed message (origin
 * "user"/"agent" by role), `aiMessage.removed` per truncated one (without it,
 * replay would resurrect retried turns). `ai_chat_commit` appends and applies
 * those events AND writes the presentation-only state — rendered `parts`, the
 * display `seq`, device-local error stubs — in ONE native transaction. It never
 * writes an event-owned column itself and never touches rows this webview
 * doesn't know (a sync merge may have written peer rows it never loaded).
 *
 * Browser (dev / Storybook): a session-scoped in-memory map. Deliberately NOT
 * a persistence fallback — the browser build is a pure UI shell and the mock
 * transport only needs the transcript to survive within the session.
 */

/** 首个全局线程的存储 id（历史遗留名；新建的全局线程用 thread-<uuid>）。 */
export { GLOBAL_CONVERSATION_ID };

/** 全局线程的 id 形状 —— 借此把书线程（裸 bookId）和全局线程区分开。 */
export const isGlobalThreadId = isGlobalConversationId;

/** 新建全局线程的 id（会话行在第一条消息落库时才产生）。 */
export function newGlobalThreadId(): string {
  return `thread-${crypto.randomUUID()}`;
}

export interface ConversationSummary {
  id: string;
  updatedAt: string;
  messageCount: number;
  /** 首条用户消息（线程还没有生成标题时，列表拿它当标题）。 */
  preview?: string;
  /** 生成的标题（`aiConversation.titled`）；生成前缺省。 */
  title?: string;
}

/** The longest title a thread may carry (mirrors the store's bound). */
export const MAX_THREAD_TITLE_CHARS = 120;

/** Row shape of the SQLite `ai_messages` projection (see storage.rs). */
interface AiMessageRow {
  id: string;
  conversationId: string;
  role: string;
  seq: number;
  content: string;
  createdAt: string;
  attachmentsJson?: string;
  partsJson?: string;
  error?: string;
  /** The failure's stable code, on error stubs (store v73; absent on older ones). */
  errorCode?: string;
  /** Where a book question was asked (store v80; absent on older ones). */
  chapterHref?: string;
}

function rowToMessage(row: AiMessageRow): ChatMessage {
  return {
    id: row.id,
    role: row.role as ChatMessage["role"],
    content: row.content,
    createdAt: row.createdAt,
    attachments: row.attachmentsJson ? (JSON.parse(row.attachmentsJson) as ChatAttachment[]) : undefined,
    // A saved turn is over: a part saved unsettled (a call "running") reads settled.
    parts: row.partsJson ? (JSON.parse(row.partsJson) as ChatAssistantPart[]).map(settlePart) : undefined,
    error: row.error || undefined,
    errorCode: (row.error && row.errorCode) || undefined,
    ...(row.chapterHref ? { chapterHref: row.chapterHref } : {}),
  };
}

function messageToRow(conversationId: string, message: ChatMessage, seq: number): AiMessageRow {
  return {
    id: message.id,
    conversationId,
    role: message.role,
    seq,
    content: message.content,
    createdAt: message.createdAt,
    attachmentsJson: message.attachments ? JSON.stringify(message.attachments) : undefined,
    partsJson: message.parts ? JSON.stringify(message.parts) : undefined,
    error: message.error,
    errorCode: message.error ? message.errorCode : undefined,
    chapterHref: message.chapterHref,
  };
}

/** Presentation state for `ai_chat_commit`, numbered in transcript order:
 *  event-backed messages contribute only `seq` + `partsJson`; error stubs are
 *  device-local rows no event describes, so they travel whole. */
function presentationRows(conversationId: string, messages: ChatMessage[]) {
  const presentation: Array<Pick<AiMessageRow, "id" | "seq" | "partsJson">> = [];
  const errorStubs: AiMessageRow[] = [];
  messages.forEach((message, seq) => {
    const row = messageToRow(conversationId, message, seq);
    if (message.error) errorStubs.push(row);
    else presentation.push({ id: row.id, seq, partsJson: row.partsJson });
  });
  return { presentation, errorStubs };
}

const memoryStore = new Map<string, ChatMessage[]>();

// ─── Event dual-write bookkeeping ────────────────────────────────────────────

/** Ids of the event-covered (non-error) messages last seen persisted. */
const knownEventIds = new Map<string, Set<string>>();

/**
 * Counts this webview's writes to each conversation (saves and clears). A
 * read that a write overtook answers with what the store held before it, so
 * it must not become the baseline the next save is diffed against: that save
 * would append again what was already saved (and start the conversation a
 * second time).
 */
const writeCounts = new Map<string, number>();

/** The baseline after this webview wrote the conversation. */
function wrote(conversationId: string, ids: Set<string>): void {
  writeCounts.set(conversationId, (writeCounts.get(conversationId) ?? 0) + 1);
  knownEventIds.set(conversationId, ids);
}

const eventable = (messages: ChatMessage[]): ChatMessage[] => messages.filter((message) => !message.error);

/**
 * Messages removed from a conversation by a write its own chat did not make
 * (a note's exchange deleted beside the page). A chat view still showing them
 * saves what it shows; without this, that save would append them again. Ids
 * are never reused, so the set only grows for the session.
 */
const retiredIds = new Map<string, Set<string>>();
const withoutRetired = (conversationId: string, messages: ChatMessage[]): ChatMessage[] => {
  const retired = retiredIds.get(conversationId);
  return retired ? messages.filter((message) => !retired.has(message.id)) : messages;
};

function toAppendedDraft(conversationId: string, message: ChatMessage, seq: number): DomainEventDraft {
  return {
    type: "aiMessage.appended",
    payload: {
      messageId: message.id,
      conversationId,
      role: message.role,
      seq,
      content: message.content,
      chapterHref: message.chapterHref || undefined,
      attachments: message.attachments?.map((attachment) =>
        attachment.kind === "image"
          ? {
              attachmentId: crypto.randomUUID(),
              kind: "image" as const,
              cacheKey: attachment.cacheKey,
              name: attachment.name,
            }
          : attachment.kind === "quote"
            ? {
                attachmentId: crypto.randomUUID(),
                kind: "quote" as const,
                text: attachment.text,
                messageId: attachment.messageId,
              }
            : {
                attachmentId: crypto.randomUUID(),
                kind: "selection" as const,
                text: attachment.text,
                anchor: attachment.cfiRange ?? undefined,
                chapterHref: attachment.chapterHref ?? undefined,
              },
      ),
    },
    createdAt: message.createdAt,
    // The user's turns are their writes; the assistant's are the agent's.
    origin: message.role === "assistant" ? "agent" : "user",
  };
}

/** Diff the new transcript against the last persisted one into event drafts. */
async function conversationEventDrafts(conversationId: string, messages: ChatMessage[]): Promise<DomainEventDraft[]> {
  let prev = knownEventIds.get(conversationId);
  if (!prev) {
    // First save without a prior load (defensive) — baseline from the store.
    const rows = await invoke<AiMessageRow[]>("ai_chat_load", { conversationId });
    prev = new Set(rows.filter((row) => !row.error).map((row) => row.id));
    knownEventIds.set(conversationId, prev);
  }
  const next = eventable(messages);
  const nextIds = new Set(next.map((message) => message.id));
  const drafts: DomainEventDraft[] = [];

  if (prev.size === 0 && next.length > 0) {
    drafts.push({
      type: "aiConversation.started",
      payload: {
        conversationId,
        bookId: isGlobalThreadId(conversationId) ? undefined : conversationId,
      },
      createdAt: next[0]?.createdAt,
    });
  }
  // Removals first: a retried turn's replacement reuses the removed message's
  // position, so the tombstone must precede the append in the applied order.
  for (const id of prev) {
    if (!nextIds.has(id)) {
      drafts.push({ type: "aiMessage.removed", payload: { messageId: id, conversationId } });
    }
  }
  for (const [seq, message] of next.entries()) {
    if (!prev.has(message.id)) drafts.push(toAppendedDraft(conversationId, message, seq));
  }
  return drafts;
}

export async function loadConversation(conversationId: string): Promise<ChatMessage[]> {
  if (!isTauri()) return memoryStore.get(conversationId) ?? [];
  const writes = writeCounts.get(conversationId) ?? 0;
  const rows = await invoke<AiMessageRow[]>("ai_chat_load", { conversationId });
  // A write that landed while this read was out is already the baseline.
  if ((writeCounts.get(conversationId) ?? 0) === writes)
    knownEventIds.set(conversationId, new Set(rows.filter((row) => !row.error).map((row) => row.id)));
  return rows.map(rowToMessage);
}

/** 全量转录（agent 的 search_conversation 原话检索用）。 */
export async function loadAllConversations(): Promise<Record<string, ChatMessage[]>> {
  if (!isTauri()) return Object.fromEntries(memoryStore);
  const rows = await invoke<AiMessageRow[]>("ai_chat_load_all");
  const grouped: Record<string, ChatMessage[]> = {};
  for (const row of rows) {
    (grouped[row.conversationId] ??= []).push(rowToMessage(row));
  }
  return grouped;
}

export async function saveConversation(
  conversationId: string,
  messages: ChatMessage[],
  origin?: DomainActor,
): Promise<void> {
  const source = origin === undefined ? undefined : stampEventCause({}, causalActor(origin));
  if (!isTauri()) {
    memoryStore.set(conversationId, withoutRetired(conversationId, messages));
    return;
  }
  const captured = structuredClone(withoutRetired(conversationId, messages));
  return runDomainWrite(async () => {
    try {
      // The events carry the conversation facts (role/seq/content/attachments);
      // the presentation carries only what no event describes — exactly the
      // columns DIFF_SPECS in storage/apply.rs excludes from the consistency
      // check. Both land in one transaction or neither does.
      const drafts = (await conversationEventDrafts(conversationId, captured)).map((draft) =>
        source ? { ...draft, origin: actorFromEvent(source, actorOrigin(draft.origin ?? origin!)) } : draft,
      );
      const { presentation, errorStubs } = presentationRows(conversationId, captured);
      await commitDomainEventBatch(drafts, {
        dispatch: (events) =>
          invoke<CommitReport>("ai_chat_commit", { conversationId, events, presentation, errorStubs }),
      });
      wrote(conversationId, new Set(eventable(captured).map((m) => m.id)));
    } catch (err) {
      // Keep the live transcript, but do not report durable completion on failure.
      log.error("persist failed", err);
      throw err;
    }
  });
}

/**
 * Remove messages from a conversation, as their own events, keeping the rest
 * as saved: a note's exchanges deleted from beside the page. The caller keeps
 * the conversation's turns out meanwhile (`conversationCommands.removeExchanges`).
 * Reads the transcript afresh, so what a sync merged in stays.
 */
export async function removeConversationMessages(
  conversationId: string,
  messageIds: readonly string[],
  origin: DomainActor = "user",
): Promise<void> {
  const removed = new Set(messageIds);
  if (removed.size === 0) return;
  const retired = retiredIds.get(conversationId) ?? new Set<string>();
  if (!isTauri()) {
    for (const id of removed) retired.add(id);
    retiredIds.set(conversationId, retired);
    const kept = (memoryStore.get(conversationId) ?? []).filter((message) => !removed.has(message.id));
    memoryStore.set(conversationId, kept);
    const marks = memoryMarks.get(conversationId);
    if (marks)
      memoryMarks.set(
        conversationId,
        marks.filter((mark) => !removed.has(mark.messageId)),
      );
    return;
  }
  return runDomainWrite(async () => {
    const rows = await invoke<AiMessageRow[]>("ai_chat_load", { conversationId });
    const current = rows.map(rowToMessage);
    knownEventIds.set(conversationId, new Set(eventable(current).map((message) => message.id)));
    const kept = current.filter((message) => !removed.has(message.id));
    if (kept.length === current.length) return;
    const drafts = (await conversationEventDrafts(conversationId, kept)).map((draft) => ({ ...draft, origin }));
    const { presentation, errorStubs } = presentationRows(conversationId, kept);
    await commitDomainEventBatch(drafts, {
      dispatch: (events) =>
        invoke<CommitReport>("ai_chat_commit", { conversationId, events, presentation, errorStubs }),
    });
    wrote(conversationId, new Set(eventable(kept).map((message) => message.id)));
    for (const id of removed) retired.add(id);
    retiredIds.set(conversationId, retired);
  });
}

export async function clearConversation(
  conversationId: string,
  origin: DomainActor = "user",
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (!isTauri()) {
    memoryStore.delete(conversationId);
    memoryTitles.delete(conversationId);
  } else {
    // The event deletes every message (including local error stubs) and
    // tombstones in the same transaction. No second projection write can
    // overwrite the event timestamp or erase a subsequently appended turn.
    const draft: DomainEventDraft = { type: "aiConversation.cleared", payload: { conversationId }, origin };
    await commitDomainEventBatch([draft], { signal });
    wrote(conversationId, new Set());
  }
  // Whatever a turn left unsaved went with the conversation.
  liveTurns.discardUnsaved(conversationId);
}

/** Preview-mode titles (the desktop store keeps them in its projection). */
const memoryTitles = new Map<string, string>();

/**
 * Name a global thread (`aiConversation.titled`): host-internal, written by
 * the agent after the thread's first exchange. `messageId` is the first user
 * message the title was written from; the store drops a title whose message
 * has left the thread (a clear and a new exchange in between).
 */
export async function titleConversation(
  conversationId: string,
  title: string,
  messageId: string,
  origin: DomainActor = "agent",
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const text = title.trim();
  if (!isGlobalThreadId(conversationId))
    throw new AppError("ui/invalid-target", "Only a global thread carries a title");
  // Counted in code points on purpose: the store bounds the title with Rust's
  // `chars().count()`, which counts Unicode scalar values, not graphemes.
  // oxlint-disable-next-line no-misused-spread
  if (!text || [...text].length > MAX_THREAD_TITLE_CHARS || !messageId)
    throw new AppError("ui/invalid-target", "A thread title is 1–120 characters and names its first message");
  if (!isTauri()) {
    if (memoryStore.get(conversationId)?.some((message) => message.id === messageId))
      memoryTitles.set(conversationId, text);
    return;
  }
  const draft: DomainEventDraft = {
    type: "aiConversation.titled",
    payload: { conversationId, title: text, messageId },
    origin,
  };
  await commitDomainEventBatch([draft], { signal });
}

/** 全局线程列表（非空会话，按最近活动排序）。 */
export async function listGlobalThreads(): Promise<ConversationSummary[]> {
  if (!isTauri()) {
    return [...memoryStore.entries()]
      .filter(([id, messages]) => isGlobalThreadId(id) && messages.length > 0)
      .map(([id, messages]) => ({
        id,
        updatedAt: messages[messages.length - 1]?.createdAt ?? "",
        messageCount: messages.length,
        preview: messages.find((m) => m.role === "user")?.content,
        title: memoryTitles.get(id),
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  const all = await invoke<ConversationSummary[]>("ai_chat_list");
  return all.filter((summary) => isGlobalThreadId(summary.id));
}

// ─── The reader's marks on answers ───────────────────────────────────────────

/** The longest passage one mark may cover (mirrors the store's bound). */
export const MAX_ANSWER_MARK_CHARS = 20_000;
/** The context kept either side of a marked quote (mirrors the store). */
export const ANSWER_MARK_CONTEXT_CHARS = 64;

/**
 * The reader's mark on words of a message (`aiMessage.marked`): emphasis
 * inside the conversation, never one of the book's marks. The marked text is
 * found again by its words and the text either side, not by the reply's
 * markup, which differs between the device that streamed the reply (its
 * rendered parts) and every other one (the reply's text).
 */
export interface AnswerMark {
  id: string;
  conversationId: string;
  messageId: string;
  quote: string;
  prefix: string;
  suffix: string;
  /** Where the quote began in the message's text (a hint among repeats). */
  start: number;
  color: HighlightColor;
  style: HighlightStyle;
  createdAt: string;
}

/** What marking needs: the words and where they are, in a message of a conversation. */
export type AnswerMarkInput = Pick<
  AnswerMark,
  "conversationId" | "messageId" | "quote" | "prefix" | "suffix" | "start" | "color" | "style"
>;

/** Which mark of which message: what changing or removing one names. */
export type AnswerMarkRef = Pick<AnswerMark, "id" | "conversationId" | "messageId">;

const memoryMarks = new Map<string, AnswerMark[]>();

/** Code points, as the store counts them (Rust `chars()`). */
// oxlint-disable-next-line no-misused-spread
const codePoints = (text: string) => [...text];

export async function loadAnswerMarks(conversationId: string): Promise<AnswerMark[]> {
  if (!isTauri()) return memoryMarks.get(conversationId) ?? [];
  return invoke<AnswerMark[]>("ai_chat_marks", { conversationId });
}

export async function markAnswer(input: AnswerMarkInput, origin: DomainActor = "user"): Promise<AnswerMark> {
  const quote = input.quote;
  const length = codePoints(quote).length;
  if (!quote.trim() || length > MAX_ANSWER_MARK_CHARS || !input.messageId || !input.conversationId)
    throw new AppError("ui/invalid-target", "A mark covers 1–20000 characters of one message");
  if (!Number.isSafeInteger(input.start) || input.start < 0)
    throw new AppError("ui/invalid-target", "A mark starts inside its message");
  const mark: AnswerMark = {
    ...input,
    id: crypto.randomUUID(),
    prefix: codePoints(input.prefix).slice(-ANSWER_MARK_CONTEXT_CHARS).join(""),
    suffix: codePoints(input.suffix).slice(0, ANSWER_MARK_CONTEXT_CHARS).join(""),
    createdAt: new Date().toISOString(),
  };
  if (!isTauri()) {
    memoryMarks.set(mark.conversationId, [...(memoryMarks.get(mark.conversationId) ?? []), mark]);
    emitAppEvent("conversations-changed", {}, origin);
    return mark;
  }
  const { id, createdAt: _createdAt, ...fields } = mark;
  await commitDomainEventBatch([
    { type: "aiMessage.marked", payload: { markId: id, ...fields }, createdAt: mark.createdAt, origin },
  ]);
  return mark;
}

/** Recolor a mark, or turn a highlight into an underline or back. A mark that is gone stays gone. */
export async function changeAnswerMark(
  { id, conversationId, messageId, color, style }: AnswerMarkRef & Pick<AnswerMark, "color" | "style">,
  origin: DomainActor = "user",
): Promise<void> {
  if (!isTauri()) {
    const marks = memoryMarks.get(conversationId) ?? [];
    memoryMarks.set(
      conversationId,
      marks.map((mark) => (mark.id === id ? { ...mark, color, style } : mark)),
    );
    emitAppEvent("conversations-changed", {}, origin);
    return;
  }
  await commitDomainEventBatch([
    { type: "aiMessage.markChanged", payload: { markId: id, conversationId, messageId, color, style }, origin },
  ]);
}

export async function unmarkAnswer(mark: AnswerMarkRef, origin: DomainActor = "user"): Promise<void> {
  if (!isTauri()) {
    const kept = (memoryMarks.get(mark.conversationId) ?? []).filter((item) => item.id !== mark.id);
    memoryMarks.set(mark.conversationId, kept);
    emitAppEvent("conversations-changed", {}, origin);
    return;
  }
  await commitDomainEventBatch([
    {
      type: "aiMessage.unmarked",
      payload: { markId: mark.id, conversationId: mark.conversationId, messageId: mark.messageId },
      origin,
    },
  ]);
}

// ─── Book conversations read as notes ────────────────────────────────────────

/** Book conversations as their notes read them: each book's saved messages, and the marks on them. */
export interface BookConversations {
  /** By book id (a book conversation's id), in transcript order. */
  messages: ReadonlyMap<string, ChatMessage[]>;
  marks: AnswerMark[];
}

/**
 * One book's conversation (`bookId`), or every library book's, as the notes
 * read it: saved messages without their rendered structure or failed turns,
 * and the reader's marks on them, from one read.
 */
export async function loadBookConversations(bookId?: string): Promise<BookConversations> {
  if (!isTauri()) {
    const messages = new Map<string, ChatMessage[]>();
    for (const [id, list] of memoryStore) {
      if (isGlobalThreadId(id) || (bookId !== undefined && id !== bookId)) continue;
      const saved = list.filter((message) => !message.error).map(({ parts: _parts, ...message }) => message);
      if (saved.length) messages.set(id, saved);
    }
    const marks = [...memoryMarks.entries()].filter(([id]) => messages.has(id)).flatMap(([, list]) => list);
    return { messages, marks };
  }
  const read = await invoke<{ messages: AiMessageRow[]; marks: AnswerMark[] }>("ai_chat_book_threads", {
    bookId: bookId ?? null,
  });
  const messages = new Map<string, ChatMessage[]>();
  for (const row of read.messages) {
    const list = messages.get(row.conversationId);
    if (list) list.push(rowToMessage(row));
    else messages.set(row.conversationId, [rowToMessage(row)]);
  }
  return { messages, marks: read.marks };
}
