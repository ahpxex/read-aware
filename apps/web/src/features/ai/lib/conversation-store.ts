import { actorFromEvent, actorOrigin, causalActor, stampEventCause, type DomainActor } from "@/platform/domain-actor";
import {
  AppError,
  foldCase,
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
 * Saves derive the conversation domain events from the transcript and what the
 * store was seen to hold: `aiConversation.started` on the empty → non-empty
 * transition, `aiMessage.appended` per message never stored before (origin
 * "user"/"agent" by role), `aiMessage.removed` per message the turn replaced
 * (without it, replay would resurrect retried turns). What the store holds
 * and the transcript does not is left alone: a sync merged it in, and the
 * chat has not read it yet. specs/conversation has the rules. `ai_chat_commit` appends and applies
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
  /** The question an answer is to (store v85; absent on older ones). */
  questionId?: string;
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
    ...(row.questionId ? { questionId: row.questionId } : {}),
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
    questionId: message.questionId,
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

// ─── What this webview knows of a stored conversation ────────────────────────

/** Only messages that events describe: a failed turn's stub is not one. */
type Ledger = {
  /**
   * Every message ever seen stored. Ids are never reused, so one of them that
   * is not there any more was removed, here or on another device, and is
   * never appended again by a chat that still shows it. Only undoing the
   * delete puts it back (`restoreConversation`).
   */
  known: Set<string>;
  /** What the last read or write found there; null before the first. */
  stored: Set<string> | null;
  /** Replaced on screen (a retry, an edit), and not removed by a save yet. */
  replaced: Set<string>;
  /** Deleted beside the chat: no save brings them back, failed turns included, until the delete is undone. */
  deleted: Set<string>;
  /** Counts the changes to the conversation; a read that one overtook is out of date. */
  changes: number;
  /** The write under way: they run one at a time, each on what the last one left. */
  writing: Promise<unknown> | null;
};
const ledgers = new Map<string, Ledger>();
function ledgerOf(conversationId: string): Ledger {
  let ledger = ledgers.get(conversationId);
  if (!ledger) {
    ledger = { known: new Set(), stored: null, replaced: new Set(), deleted: new Set(), changes: 0, writing: null };
    ledgers.set(conversationId, ledger);
  }
  return ledger;
}

function found(ledger: Ledger, ids: Iterable<string>): void {
  ledger.stored = new Set(ids);
  for (const id of ledger.stored) ledger.known.add(id);
}

function inOrder<T>(ledger: Ledger, write: () => Promise<T>): Promise<T> {
  const work = ledger.writing ? ledger.writing.then(write) : write();
  // The next write runs whether or not this one was taken; its caller hears of the failure.
  const settled = work.then(
    () => {},
    () => {},
  );
  ledger.writing = settled;
  void settled.then(() => {
    if (ledger.writing === settled) ledger.writing = null;
  });
  return work;
}

const eventable = <T extends { error?: string }>(messages: readonly T[]): T[] =>
  messages.filter((message) => !message.error);
const idsOf = (messages: readonly { id: string; error?: string }[]) => eventable(messages).map((message) => message.id);

/** `messages` without what was deleted beside the chat. */
export function withoutDeleted(conversationId: string, messages: readonly ChatMessage[]): ChatMessage[] {
  const deleted = ledgers.get(conversationId)?.deleted;
  return messages.filter((message) => !deleted?.has(message.id));
}

/**
 * Whether there is nothing left to save of `messages`: the store has had every
 * one, and what they took the place of has left it.
 */
export function isStored(conversationId: string, messages: readonly ChatMessage[]): boolean {
  const ledger = ledgers.get(conversationId);
  return !ledger?.replaced.size && messages.every((message) => !message.error && ledger?.known.has(message.id));
}

/** Something else changed the conversation in the store (a sync merge): a read under way reads again. */
export function conversationChanged(conversationId: string): void {
  ledgerOf(conversationId).changes++;
}

const toRemovedDraft = (conversationId: string, messageId: string): DomainEventDraft => ({
  type: "aiMessage.removed",
  payload: { messageId, conversationId },
});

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
      questionId: message.questionId,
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

/** The events that bring the store from what it is known to hold to `messages`. */
async function conversationEventDrafts(
  conversationId: string,
  ledger: Ledger,
  messages: ChatMessage[],
): Promise<DomainEventDraft[]> {
  if (!ledger.stored) {
    // First save without a prior load (defensive).
    found(ledger, idsOf(await invoke<AiMessageRow[]>("ai_chat_load", { conversationId })));
  }
  const next = eventable(messages);
  const drafts: DomainEventDraft[] = [];
  if (!ledger.stored?.size && next.length > 0) {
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
  for (const id of ledger.replaced) if (ledger.known.has(id)) drafts.push(toRemovedDraft(conversationId, id));
  for (const [seq, message] of next.entries())
    if (!ledger.known.has(message.id)) drafts.push(toAppendedDraft(conversationId, message, seq));
  return drafts;
}

export async function loadConversation(conversationId: string): Promise<ChatMessage[]> {
  if (!isTauri()) return memoryStore.get(conversationId) ?? [];
  const ledger = ledgerOf(conversationId);
  // A change that landed while the read was out may be missing from it.
  for (;;) {
    const { changes } = ledger;
    const rows = await invoke<AiMessageRow[]>("ai_chat_load", { conversationId });
    if (ledger.changes !== changes) continue;
    found(ledger, idsOf(rows));
    return rows.map(rowToMessage);
  }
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

/**
 * Commit events and the presentation of the transcript they leave, in one
 * transaction: a save's, or (`restored`) those that undo a delete, which leave
 * a thread that comes back whole where it was in the list (`updatedAt`).
 */
async function commitTranscript(
  conversationId: string,
  drafts: DomainEventDraft[],
  messages: ChatMessage[],
  restored?: { updatedAt?: string },
) {
  const { presentation, errorStubs } = presentationRows(conversationId, messages);
  await commitDomainEventBatch(drafts, {
    dispatch: (events) => {
      const save = { conversationId, events, presentation, errorStubs };
      return restored
        ? invoke<CommitReport>("ai_chat_restore", { ...save, updatedAt: restored.updatedAt ?? null })
        : invoke<CommitReport>("ai_chat_commit", save);
    },
  });
  const ledger = ledgerOf(conversationId);
  ledger.changes++;
  found(ledger, idsOf(messages));
}

/**
 * Save the transcript a turn left on screen. `replaced` are the messages it
 * took out (the answer asked for again, an edited question): only those leave
 * the store. A save the store refuses keeps them for the next one.
 */
export async function saveConversation(
  conversationId: string,
  messages: ChatMessage[],
  origin?: DomainActor,
  replaced: readonly string[] = [],
): Promise<void> {
  const source = origin === undefined ? undefined : stampEventCause({}, causalActor(origin));
  if (!isTauri()) {
    memoryStore.set(conversationId, withoutDeleted(conversationId, messages));
    return;
  }
  const captured = structuredClone(messages);
  const ledger = ledgerOf(conversationId);
  for (const id of replaced) ledger.replaced.add(id);
  return runDomainWrite(() =>
    inOrder(ledger, async () => {
      try {
        const next = withoutDeleted(conversationId, captured);
        // The events carry the conversation facts (role/seq/content/attachments);
        // the presentation carries only what no event describes — exactly the
        // columns DIFF_SPECS in storage/apply.rs excludes from the consistency
        // check. Both land in one transaction or neither does.
        const drafts = (await conversationEventDrafts(conversationId, ledger, next)).map((draft) =>
          source ? { ...draft, origin: actorFromEvent(source, actorOrigin(draft.origin ?? origin!)) } : draft,
        );
        const removing = [...ledger.replaced];
        await commitTranscript(conversationId, drafts, next);
        for (const id of removing) ledger.replaced.delete(id);
      } catch (err) {
        // Keep the live transcript, but do not report durable completion on failure.
        log.error("persist failed", err);
        throw err;
      }
    }),
  );
}

/** What a delete took out of a conversation: enough to put it back as it was. */
export type DeletedMessages = Readonly<{
  conversationId: string;
  /** What the conversation said before, for the places of what was taken out. */
  transcript: readonly ChatMessage[];
  /** What was taken out of it, saved or not. */
  removed: ReadonlySet<string>;
  /** The reader's marks that went with them. */
  marks: readonly AnswerMark[];
  /** A thread deleted whole: its title, and when it was last active. */
  title?: string;
  updatedAt?: string;
}>;

/** `messages` with those of `from` that `returns` names, each after the one it followed there. */
function withReturned(
  messages: readonly ChatMessage[],
  from: readonly ChatMessage[],
  returns: (message: ChatMessage) => boolean,
): ChatMessage[] {
  const all = [...messages];
  const present = new Set(all.map((message) => message.id));
  let previous: string | null = null;
  for (const message of from) {
    if (!present.has(message.id)) {
      if (!returns(message)) continue;
      all.splice(all.findIndex((item) => item.id === previous) + 1, 0, message);
      present.add(message.id);
    }
    previous = message.id;
  }
  return all;
}

const withRestored = (messages: readonly ChatMessage[], { transcript, removed }: DeletedMessages) =>
  withReturned(messages, transcript, (message) => removed.has(message.id));

/** The stored transcript, with what is on screen and not saved yet: what the reader sees before a delete.
 *  What was saved and is no longer stored, another device has deleted: a view that has not read that yet
 *  does not bring it back. */
function saidIn(conversationId: string, stored: readonly ChatMessage[]): ChatMessage[] {
  const ledger = ledgers.get(conversationId);
  const kept = stored.filter((message) => !ledger?.replaced.has(message.id));
  const held = withoutDeleted(conversationId, liveTurns.held(conversationId) ?? []);
  return withReturned(kept, held, (message) => !ledger?.known.has(message.id));
}

/**
 * Remove messages from a conversation, as their own events, keeping the rest
 * as saved: a note's exchanges deleted from beside the page. Reads the
 * transcript afresh, so what a sync merged in stays. A turn may be running
 * meanwhile: what it shows and saves leaves the deleted messages out, and
 * messages no save has stored yet are deleted all the same. Answers with what
 * it took out, for `restoreConversation`.
 */
export async function removeConversationMessages(
  conversationId: string,
  messageIds: readonly string[],
  origin: DomainActor = "user",
): Promise<DeletedMessages> {
  const removed = new Set(messageIds);
  if (removed.size === 0) return { conversationId, transcript: [], removed, marks: [] };
  const ledger = ledgerOf(conversationId);
  const taken = (stored: readonly ChatMessage[], marks: readonly AnswerMark[]): DeletedMessages => ({
    conversationId,
    transcript: saidIn(conversationId, stored),
    removed,
    marks: marks.filter((mark) => removed.has(mark.messageId)),
  });
  const gone = () => {
    for (const id of removed) ledger.deleted.add(id);
    liveTurns.removeMessages(conversationId, removed, origin, (left) => isStored(conversationId, left));
  };
  if (!isTauri()) {
    const stored = memoryStore.get(conversationId) ?? [];
    const marks = memoryMarks.get(conversationId) ?? [];
    const deleted = taken(stored, marks);
    gone();
    memoryStore.set(
      conversationId,
      stored.filter((message) => !removed.has(message.id)),
    );
    memoryMarks.set(
      conversationId,
      marks.filter((mark) => !removed.has(mark.messageId)),
    );
    return deleted;
  }
  return runDomainWrite(() =>
    inOrder(ledger, async () => {
      const rows = await invoke<AiMessageRow[]>("ai_chat_load", { conversationId });
      found(ledger, idsOf(rows));
      const replaced = [...ledger.replaced];
      const leaves = (id: string) => removed.has(id) || ledger.replaced.has(id);
      const current = rows.map(rowToMessage);
      const deleted = taken(current, await loadAnswerMarks(conversationId));
      const kept = current.filter((message) => !leaves(message.id));
      if (kept.length < current.length) {
        const drafts = idsOf(current)
          .filter(leaves)
          .map((id) => ({ ...toRemovedDraft(conversationId, id), origin }));
        await commitTranscript(conversationId, drafts, kept);
      }
      for (const id of replaced) ledger.replaced.delete(id);
      gone();
      return deleted;
    }),
  );
}

/** Everything in a conversation, as deleting it whole takes it out. */
async function wholeConversation(conversationId: string): Promise<DeletedMessages> {
  const [stored, marks, threads] = await Promise.all([
    isTauri()
      ? invoke<AiMessageRow[]>("ai_chat_load", { conversationId }).then((rows) => rows.map(rowToMessage))
      : (memoryStore.get(conversationId) ?? []),
    loadAnswerMarks(conversationId),
    listGlobalThreads(),
  ]);
  const thread = threads.find((item) => item.id === conversationId);
  const transcript = saidIn(conversationId, stored);
  return {
    conversationId,
    transcript,
    removed: new Set(transcript.map((message) => message.id)),
    marks,
    title: thread?.title,
    updatedAt: thread?.updatedAt,
  };
}

/** Delete a whole conversation, and answer with what was in it, for `restoreConversation`. */
export async function deleteConversation(
  conversationId: string,
  origin: DomainActor = "user",
  signal?: AbortSignal,
): Promise<DeletedMessages> {
  const deleted = await wholeConversation(conversationId);
  await clearConversation(conversationId, origin, signal);
  return deleted;
}

/** The events that put `returning` back, at their places in `next`, with their marks and the thread's title. */
function restoredDrafts(
  deleted: DeletedMessages,
  next: readonly ChatMessage[],
  returning: ReadonlySet<string>,
  origin: DomainActor,
): DomainEventDraft[] {
  const { conversationId } = deleted;
  const said = eventable(next);
  const drafts: DomainEventDraft[] = [];
  if (said.length > 0 && said.every((message) => returning.has(message.id)))
    drafts.push({
      type: "aiConversation.started",
      payload: { conversationId, bookId: isGlobalThreadId(conversationId) ? undefined : conversationId },
      createdAt: said[0]?.createdAt,
      origin,
    });
  for (const [seq, message] of said.entries())
    if (returning.has(message.id)) drafts.push(toAppendedDraft(conversationId, message, seq));
  for (const mark of deleted.marks) if (returning.has(mark.messageId)) drafts.push(toMarkedDraft(mark, origin));
  const first = said.find((message) => message.role === "user");
  if (deleted.title && first && returning.has(first.id))
    drafts.push({
      type: "aiConversation.titled",
      payload: { conversationId, title: deleted.title, messageId: first.id },
      origin: "agent",
    });
  return drafts;
}

/**
 * Undo a delete: what it took out comes back where it was, the same messages
 * under the same ids, with their marks (and a whole thread's title and place
 * in the list). What was said meanwhile stays, and so does what a running turn
 * is saying.
 */
export async function restoreConversation(deleted: DeletedMessages, origin: DomainActor = "user"): Promise<void> {
  const { conversationId, removed } = deleted;
  const ledger = ledgerOf(conversationId);
  const back = () => {
    for (const id of removed) ledger.deleted.delete(id);
    liveTurns.restoreMessages(conversationId, (messages) => withRestored(messages, deleted));
  };
  if (!isTauri()) {
    const stored = memoryStore.get(conversationId) ?? [];
    memoryStore.set(conversationId, withRestored(stored, deleted));
    const marks = memoryMarks.get(conversationId) ?? [];
    memoryMarks.set(conversationId, [
      ...marks,
      ...deleted.marks.filter((mark) => !marks.some((item) => item.id === mark.id)),
    ]);
    if (deleted.title && !stored.length) memoryTitles.set(conversationId, deleted.title);
    back();
    return;
  }
  const source = stampEventCause({}, causalActor(origin));
  return runDomainWrite(() =>
    inOrder(ledger, async () => {
      const rows = await invoke<AiMessageRow[]>("ai_chat_load", { conversationId });
      const current = rows.map(rowToMessage);
      const next = withRestored(current, deleted);
      if (next.length > current.length) {
        const present = new Set(current.map((message) => message.id));
        const returning = new Set(next.map((message) => message.id).filter((id) => !present.has(id)));
        const drafts = restoredDrafts(deleted, next, returning, origin).map((draft) => ({
          ...draft,
          origin: actorFromEvent(source, actorOrigin(draft.origin ?? origin)),
        }));
        await commitTranscript(conversationId, drafts, next, {
          updatedAt: current.length ? undefined : deleted.updatedAt,
        });
      }
      back();
    }),
  );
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
    memoryMarks.delete(conversationId);
  } else {
    // The event deletes every message (including local error stubs) and
    // tombstones in the same transaction. No second projection write can
    // overwrite the event timestamp or erase a subsequently appended turn.
    const draft: DomainEventDraft = { type: "aiConversation.cleared", payload: { conversationId }, origin };
    const ledger = ledgerOf(conversationId);
    await inOrder(ledger, () => commitDomainEventBatch([draft], { signal }));
    ledger.changes++;
    ledger.replaced.clear();
    found(ledger, []);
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

/** A conversation with the words searched for: the newest message that has them, and the thread's name. */
export interface ConversationMatch {
  conversationId: string;
  messageId: string;
  content: string;
  createdAt: string;
  title?: string;
}

/**
 * The conversations in which `query` was said, or that are called so, global
 * threads and books' own alike, the one it was last said in first.
 */
export async function searchConversations(query: string, limit: number): Promise<ConversationMatch[]> {
  if (isTauri()) return invoke<ConversationMatch[]>("ai_chat_search", { query, limit });
  const needle = foldCase(query.trim());
  if (!needle) return [];
  return [...memoryStore.entries()]
    .flatMap(([conversationId, messages]): ConversationMatch[] => {
      const title = memoryTitles.get(conversationId);
      const said =
        messages.findLast((message) => foldCase(message.content).includes(needle)) ??
        (title && foldCase(title).includes(needle) ? messages.at(-1) : undefined);
      return said
        ? [{ conversationId, messageId: said.id, content: said.content, createdAt: said.createdAt, title }]
        : [];
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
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

function toMarkedDraft(mark: AnswerMark, origin: DomainActor): DomainEventDraft {
  const { id, createdAt, conversationId, messageId, quote, prefix, suffix, start, color, style } = mark;
  return {
    type: "aiMessage.marked",
    payload: { markId: id, conversationId, messageId, quote, prefix, suffix, start, color, style },
    createdAt,
    origin,
  };
}

/** Add a mark as it stands: a new one, or one just taken off its answer (`restoreAnswerMark`). */
async function putMark(mark: AnswerMark, origin: DomainActor): Promise<void> {
  if (isTauri()) {
    await commitDomainEventBatch([toMarkedDraft(mark, origin)]);
    return;
  }
  memoryMarks.set(mark.conversationId, [...(memoryMarks.get(mark.conversationId) ?? []), mark]);
  emitAppEvent("conversations-changed", {}, origin);
}

/** Undo taking a mark off its answer: the same mark, of the same time. */
export const restoreAnswerMark = (mark: AnswerMark, origin: DomainActor = "user"): Promise<void> =>
  putMark(mark, origin);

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
  await putMark(mark, origin);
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
