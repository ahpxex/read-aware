import { getDefaultStore } from "jotai";
import {
  actorFromEvent,
  causalActor,
  mergeEventCauses,
  stampEventCause,
  type DomainActor,
} from "@/platform/domain-actor";
import { readingRuntime } from "@/domain/reading-runtime";
import { activeGlobalThreadSourceAtom } from "../state/global-thread";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { errorCode } from "@read-aware/core";
import { describeError, useTranslation, type ErrorDescription } from "@/i18n";
import { onAppEvent } from "@/platform/app-events";
import { createLogger } from "@/platform/logger";
import { conversationCommands, conversationRuntime } from "@/domain/conversation-control";
import { appendStreamChunk, finalizeParts, partsText } from "../lib/chat-stream";
import { getChatTransport } from "../lib/chat-transport";
import type { ChatAssistantPart, ChatAttachment, ChatMessage, ChatReadingCursor } from "../lib/chat-types";
import {
  conversationChanged,
  isStored,
  loadConversation,
  saveConversation,
  withoutDeleted,
} from "../lib/conversation-store";
import { liveTurns, type ConversationTurnState } from "../lib/live-turns";

function useConversationValue<T>(initial: T, id: string) {
  const [state, setState] = useState(() => stampEventCause({ value: initial, id }, "system"));
  const set = useCallback((value: T, source: DomainActor) => setState(stampEventCause({ value, id }, source)), [id]);
  return [state.value, set, state] as const;
}

/** A chapter a question is asked on; null for questions that never had one. */
export type QuestionChapter = { chapterHref: string | null };

export interface BookConversation {
  messages: ChatMessage[];
  /**
   * The persisted conversation is not on screen yet: its read is in flight or
   * failed (`loadFailure`). Nothing can be sent meanwhile.
   */
  isLoading: boolean;
  /** The persisted conversation could not be read: an error, never an empty chat. */
  loadFailure: ErrorDescription | null;
  /** Read the persisted conversation again after `loadFailure`. */
  retryLoad: () => void;
  /**
   * The store did not take what the last turn put on screen (its reply, or
   * the question when nothing came back): it stays shown in `messages`,
   * marked as not saved, until a save succeeds. A failed turn that could not
   * be saved is not one: its row says it failed, and its retry saves it.
   */
  saveFailure: ErrorDescription | null;
  /** Save what `saveFailure` left unsaved again. */
  retrySave: () => void;
  isStreaming: boolean;
  /** The assistant turn assembled so far — prose, thinking and tool steps in order. */
  streamingParts: ChatAssistantPart[];
  /** The id the reply being written will be saved under. */
  streamingId: string | null;
  /** Human-readable progress from the transport (e.g. "Thinking…"). */
  status: string | null;
  /**
   * Send a new turn. Like `retry` and `edit`, it is taken (true) while the
   * last turn's reply is still being saved, and starts once that save settles.
   * `place` is the chapter whose questions it goes on with; without it a
   * question with no passage belongs to the chapter being read.
   */
  send: (text: string, attachments?: ChatAttachment[], place?: QuestionChapter) => boolean;
  /**
   * Retry a failed model step from the runtime checkpoint; successful replies
   * regenerate from scratch. No-op while streaming or on an empty transcript.
   */
  retry: () => boolean;
  /**
   * Replace the last user turn with new text and answer it afresh: the turn
   * and everything after it leave the transcript, and the edited question is
   * sent as a new turn (its attachments kept) on a reset thread. Only the last
   * user turn is editable — the transcript is linear, with no branches to keep
   * an earlier exchange in. No-op while streaming, for any other message, or
   * when the edit would leave the turn empty.
   */
  edit: (messageId: string, text: string) => boolean;
  stop: () => void;
  clear: () => Promise<void>;
}

/**
 * Owns the per-book conversation: loads it from the store, sends a turn through
 * the response seam, streams the reply, and persists each committed turn. The
 * components stay pure — all the async orchestration lives here.
 *
 * Failures live on the message, not the conversation: a failed turn commits an
 * assistant message carrying `error` (possibly with a partial reply), and the
 * transcript renders the inline error row + retry on it.
 */
const log = createLogger("ai");
const NO_PARTS: readonly ChatAssistantPart[] = [];

/** A conversation with no turn yet: not streaming, one stable stamped value per id. */
function idleStreamingFor(cache: Map<string, ConversationTurnState["streaming"]>, id: string) {
  let value = cache.get(id);
  if (!value) {
    value = stampEventCause({ value: false, id }, "system");
    cache.set(id, value);
  }
  return value;
}

export function useBookConversation(
  bookId: string,
  bookTitle: string,
  thread: "book" | "global" = "book",
  /** Live reader viewport sampled at send time; book thread only. */
  readingCursor: ChatReadingCursor | null = null,
  /**
   * Nothing is read, bound or sent until it is true: a reader that opens, or
   * stands by, holds its book before the book's conversation is wanted.
   */
  active = true,
): BookConversation {
  const { t } = useTranslation("ai");
  const [messages, setReadMessages, messagesSource] = useConversationValue<ChatMessage[]>([], bookId);
  const [isLoading, setIsLoading, loadingSource] = useConversationValue(true, bookId);
  // Keyed by the conversation, so a failure never shows on the next one.
  const [loadFailure, setLoadFailure] = useState<{ id: string; error: ErrorDescription } | null>(null);
  const [loadRequest, setLoadRequest] = useState(0);
  const retryLoad = useCallback(() => setLoadRequest((request) => request + 1), []);
  // The conversation's running turn lives outside this view (see LiveTurns):
  // the view may unmount mid-turn — the agent opening a book replaces the
  // Agent page — and a view mounted later shows the same turn.
  const subscribeTurn = useCallback((listener: () => void) => liveTurns.subscribe(bookId, listener), [bookId]);
  const getTurn = useCallback(() => liveTurns.get(bookId), [bookId]);
  const turnState = useSyncExternalStore(subscribeTurn, getTurn, getTurn);
  const [idleStreaming] = useState(() => new Map<string, ConversationTurnState["streaming"]>());
  const streamingSource = turnState?.streaming ?? idleStreamingFor(idleStreaming, bookId);
  const isStreaming = streamingSource.value;
  const streamingParts = (turnState?.turn?.parts ?? NO_PARTS) as ChatAssistantPart[];
  const streamingId = turnState?.turn?.reply ?? null;
  const status = turnState?.turn?.status ?? null;
  // What a turn said is what the conversation shows until the store has it: in
  // every view, also one that did not send it, and the next turn builds on it
  // (its save then carries what could not be saved to the store).
  const unsaved = turnState?.unsaved ?? null;
  const held = (unsaved?.messages ?? turnState?.transcript ?? null) as ChatMessage[] | null;
  const shownMessages = held ?? messages;
  const saveFailure = useMemo(
    () => (unsaved && !unsaved.messages.at(-1)?.error ? describeError(unsaved.error) : null),
    [unsaved],
  );

  // Latest shown messages, reachable synchronously inside the async turn.
  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = shownMessages;
  const setMessages = useCallback(
    (next: ChatMessage[], source: DomainActor) => {
      // What is sent before the next render builds on what was just read.
      messagesRef.current = next;
      setReadMessages(next, source);
    },
    [setReadMessages],
  );
  // Once the store has what a turn said, the view goes on showing it.
  const heldSource = useRef(streamingSource);
  heldSource.current = streamingSource;
  useLayoutEffect(() => {
    if (held) setMessages(held, actorFromEvent(heldSource.current));
  }, [held, setMessages]);

  // The store changed and this view has not read it since; a ref because the
  // app-event handler and the turn's end both need the value synchronously.
  const pendingReloadRef = useRef<object | null>(null);
  const reloadRevision = useRef(0);
  // Which conversation the hook is currently mounted on — a reload resolving
  // after the user switched books must not paint the old transcript.
  const mountedIdRef = useRef(bookId);
  mountedIdRef.current = bookId;
  // The conversation `messagesRef` is of, once it has been read.
  const openedRef = useRef<string | null>(null);
  // Sampled at send time via a ref so `send` stays stable across page turns.
  const readingCursorRef = useRef<ChatReadingCursor | null>(readingCursor);
  readingCursorRef.current = readingCursor;
  const bindingRef = useRef<ReturnType<typeof conversationRuntime.bind> | null>(null);
  const openingSource = useRef<DomainActor>("system");
  const published = useRef<{
    messages: typeof messagesSource;
    loading: typeof loadingSource;
    streaming: typeof streamingSource;
  } | null>(null);
  useEffect(() => {
    if (!active) return;
    const source =
      thread === "global" ? getDefaultStore().get(activeGlobalThreadSourceAtom) : readingRuntime.snapshot();
    openingSource.current =
      ("id" in source ? source.id : source.bookId) === bookId ? actorFromEvent(source) : causalActor("system");
    const binding = conversationRuntime.bind({ kind: thread, id: bookId }, openingSource.current);
    published.current = null;
    bindingRef.current = binding;
    return () => {
      binding.dispose();
      if (bindingRef.current === binding) bindingRef.current = null;
    };
  }, [active, bookId, thread]);
  useEffect(() => {
    if (!active || [messagesSource, loadingSource, streamingSource].some((value) => value.id !== bookId)) return;
    const previous = published.current;
    const sources = [
      ...(!previous || previous.messages.value.length !== messages.length ? [messagesSource] : []),
      ...(!previous || previous.loading.value !== isLoading ? [loadingSource] : []),
      ...(!previous || previous.streaming.value !== isStreaming ? [streamingSource] : []),
    ];
    if (sources.length)
      bindingRef.current?.update(
        { loading: isLoading, streaming: isStreaming, messageCount: messages.length },
        actorFromEvent(mergeEventCauses(sources, {})),
      );
    published.current = { messages: messagesSource, loading: loadingSource, streaming: streamingSource };
  }, [active, bookId, thread, isLoading, isStreaming, messages.length, messagesSource, loadingSource, streamingSource]);

  // (Re)load the persisted conversation when the book changes, or when the
  // reader retries a read that failed. A turn still running in the previous
  // conversation goes on and commits there. A failed read stays loading (the
  // conversation is not on screen, so nothing is sent into it) and says so.
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const source = openingSource.current;
    reloadRevision.current++;
    pendingReloadRef.current = null;
    setMessages([], source);
    setIsLoading(true, source);
    setLoadFailure(null);
    void loadConversation(bookId)
      .then((loaded) => {
        if (!alive) return;
        // While a turn holds the conversation, what it says is on screen, and
        // the store is read again once it has that.
        const said = liveTurns.held(bookId);
        if (said) pendingReloadRef.current = stampEventCause({}, source);
        setMessages(said ? [...said] : loaded, source);
        openedRef.current = bookId;
        setIsLoading(false, source);
      })
      .catch((error) => {
        if (!alive) return;
        log.warn("Conversation load failed", error);
        setLoadFailure({ id: bookId, error: describeError(error) });
      });
    return () => {
      alive = false;
      openedRef.current = null;
    };
  }, [active, bookId, thread, loadRequest, setMessages, setIsLoading]);

  /**
   * Re-read the persisted transcript: a sync pull may have merged another
   * device's messages underneath this conversation. While a turn holds it,
   * what the turn said is on screen and the read waits until the store has
   * that; checked again when the read answers, since a turn may have started
   * meanwhile.
   */
  const reloadFromStore = useCallback(
    (origin: DomainActor) => {
      // Not opened yet: opening reads it as it is then.
      if (!bindingRef.current) return;
      const source = actorFromEvent(
        mergeEventCauses(
          [...(pendingReloadRef.current ? [pendingReloadRef.current] : []), stampEventCause({}, origin)],
          {},
        ),
      );
      pendingReloadRef.current = stampEventCause({}, source);
      const revision = ++reloadRevision.current;
      const id = mountedIdRef.current,
        owner = bindingRef.current;
      if (liveTurns.held(id)) return;
      void loadConversation(id)
        .then((loaded) => {
          if (mountedIdRef.current !== id || bindingRef.current !== owner || revision !== reloadRevision.current)
            return;
          if (liveTurns.held(id)) return;
          pendingReloadRef.current = null;
          setMessages(loaded, source);
        })
        .catch((error) => log.warn("Conversation refresh failed", error));
    },
    [setMessages],
  );

  useEffect(
    () =>
      onAppEvent("conversations-changed", (event) => {
        const id = mountedIdRef.current;
        conversationChanged(id);
        // What was deleted beside the chat leaves the screen before the store is read again.
        const left = withoutDeleted(id, messagesRef.current);
        if (left.length < messagesRef.current.length) setMessages(left, actorFromEvent(event));
        reloadFromStore(actorFromEvent(event));
      }),
    [reloadFromStore, setMessages],
  );

  // What an undone delete puts back is on screen before the store is read
  // again: a question asked in between goes on from it, too.
  useEffect(
    () =>
      liveTurns.onRestored(bookId, (putBack) => {
        if (openedRef.current === bookId) setMessages(putBack(messagesRef.current), causalActor("user"));
      }),
    [bookId, setMessages],
  );

  // The store has what the turn said: a read that waited for that runs.
  const isHeld = held !== null;
  useEffect(() => {
    const pending = pendingReloadRef.current;
    if (!isHeld && !isLoading && pending) reloadFromStore(actorFromEvent(pending));
  }, [isHeld, isLoading, reloadFromStore]);

  /**
   * The shared turn body: persist the user turn, stream the reply, commit the
   * assistant message. Regeneration rebuilds from the persisted transcript;
   * failure retry replays completed presentation and resumes the model step.
   */
  const runTurn = useCallback(
    (
      history: ChatMessage[],
      userMessage: ChatMessage,
      mode?: "retry" | "regenerate",
      /** What the question took the place of, which its save removes from the store. */
      replaced: readonly ChatMessage[] = [],
    ) => {
      const source = causalActor("user");
      let completionSource = source;
      const withUser = [...history, userMessage];
      const persisted = saveConversation(
        bookId,
        withUser,
        source,
        replaced.map((message) => message.id),
      );

      const controller = new AbortController();
      const stop = (origin: DomainActor) => {
        if (controller.signal.aborted) return;
        completionSource = actorFromEvent(
          mergeEventCauses([stampEventCause({}, source), stampEventCause({}, causalActor(origin))], {}),
        );
        controller.abort();
      };
      const reply = crypto.randomUUID();
      let live = liveTurns.start(
        bookId,
        { parts: [], status: null, stop, question: userMessage.id, reply },
        source,
        withUser,
      );

      const work = (async () => {
        let assembled: ChatAssistantPart[] = [];
        let failure: string | null = null;
        let failureCode: string | undefined;
        try {
          // The truncated transcript must be on disk before the agent
          // rehydrates from it (load-bearing for retry on the global thread).
          await persisted;
          controller.signal.throwIfAborted();
          const stream = getChatTransport().sendTurn(
            {
              bookId,
              bookTitle,
              history,
              message: userMessage,
              thread,
              readingCursor: readingCursorRef.current,
              reset: mode === "regenerate",
              retry: mode === "retry",
            },
            controller.signal,
          );
          for await (const chunk of stream) {
            if (controller.signal.aborted) break;
            if (chunk.type === "status") {
              live = liveTurns.update(bookId, live, { status: chunk.status });
            } else {
              assembled = appendStreamChunk(assembled, chunk);
              live = liveTurns.update(bookId, live, { parts: assembled });
            }
          }
        } catch (err) {
          const aborted = controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError");
          if (!aborted) {
            // Raw detail goes to the log and (as diagnostics context) into the
            // message's `error` column; the UI renders localized copy from the
            // stable `errorCode` instead of ever showing the raw text.
            log.error("chat turn failed", err);
            failure = err instanceof Error && err.message ? err.message : t("chat.error.generic");
            failureCode = errorCode(err);
          }
        } finally {
          // Commit whatever was produced — even a partial reply after a stop —
          // so the conversation stays a faithful record. Reference parts
          // contribute nothing to `content`, so a cards-only reply must still
          // persist; a failure with no output persists an error-only stub so
          // the retry affordance has a message to live on.
          const parts = finalizeParts(assembled);
          const content = partsText(parts);
          const hasStructuredOutput = parts.some((part) => part.type === "reference" || part.type === "interaction");
          // As it is by now: what was deleted meanwhile has left it, and what was put back is in it.
          const asked = withoutDeleted(bookId, liveTurns.held(bookId) ?? withUser);
          // A question deleted while it was answered takes the answer with it.
          const answer: ChatMessage[] =
            asked.some((message) => message.id === userMessage.id) && (content || hasStructuredOutput || failure)
              ? [
                  {
                    id: reply,
                    role: "assistant",
                    content,
                    createdAt: new Date().toISOString(),
                    questionId: userMessage.id,
                    parts: parts.length > 0 ? parts : undefined,
                    error: failure ?? undefined,
                    errorCode: failure ? failureCode : undefined,
                  },
                ]
              : [];
          const said = [...asked, ...answer];
          // The reply is on screen in the tick the turn ends, before the store has it.
          liveTurns.end(bookId, live, completionSource, said);
          // What the turn shows must reach the store; the store already logged
          // a save it refused. It then stays on screen, marked as not saved,
          // until it is saved (see `retrySave`) or, for a failed turn, asked again.
          await (answer.length > 0 ? saveConversation(bookId, said, completionSource) : persisted).then(
            () => liveTurns.saved(bookId, null),
            (error: unknown) => {
              const left = withoutDeleted(bookId, liveTurns.held(bookId) ?? said);
              liveTurns.saved(bookId, isStored(bookId, left) ? null : { messages: left, error });
            },
          );
        }
      })();
      conversationRuntime.track(bookId, stop, work);
    },
    [bookId, bookTitle, thread, t],
  );

  /**
   * Starts the turn `begin` builds from the transcript then shown, now or once
   * the last turn's save has settled. A reply is on screen, with its Send,
   * Regenerate and Edit, before the store has taken it; a turn started in
   * between would save against a transcript the store does not hold yet, so
   * the reader's request waits for that save instead of being refused. It is
   * refused while a turn runs or the conversation is being cleared, and one
   * that waits is let go by a stop or a clear. `begin` runs again when it
   * starts, on the transcript then shown, or, once the reader has left, on the
   * one the last turn left: a deletion, a sync or a turn that waited before it
   * may have changed it meanwhile.
   */
  const startTurn = useCallback(
    (begin: (current: ChatMessage[]) => (() => void) | null): boolean => {
      if (isLoading || liveTurns.running(bookId) || conversationRuntime.isControlling(bookId)) return false;
      const start = begin(messagesRef.current);
      if (!start) return false;
      if (conversationRuntime.canStart(bookId)) {
        start();
        return true;
      }
      const asked = messagesRef.current;
      const halts = conversationRuntime.haltCount(bookId);
      conversationRuntime
        .whenFree(bookId, () => {
          if (conversationRuntime.haltCount(bookId) !== halts) return;
          const current = openedRef.current === bookId ? messagesRef.current : (liveTurns.last(bookId) ?? asked);
          begin(withoutDeleted(bookId, current))?.();
        })
        .catch((error: unknown) => log.error("A turn that waited could not start", error));
      return true;
    },
    [bookId, isLoading],
  );

  const send = useCallback(
    (text: string, attachments?: ChatAttachment[], place?: QuestionChapter) => {
      const trimmed = text.trim();
      const hasAttachment = !!attachments && attachments.length > 0;
      if (!trimmed && !hasAttachment) return false;
      // A book question belongs, as a note, to its passage, or else to the
      // chapter whose questions it goes on with, or the one the reader is in now.
      const chapterHref =
        thread === "book" ? (place ? place.chapterHref : readingCursorRef.current?.chapter) : undefined;
      const userMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: trimmed,
        createdAt: new Date().toISOString(),
        attachments: hasAttachment ? attachments : undefined,
        ...(chapterHref ? { chapterHref } : {}),
      };
      return startTurn((current) => () => runTurn(current, userMessage));
    },
    [startTurn, runTurn, thread],
  );

  const retry = useCallback(() => {
    if (conversationRuntime.isWaited(bookId)) return false;
    const question = messagesRef.current.findLast((message) => message.role === "user");
    return startTurn((current) => {
      const lastUserIndex = current.findLastIndex((message) => message.role === "user");
      if (!question || current[lastUserIndex]?.id !== question.id) return null;
      // Same user message object — id, attachments and timestamp preserved.
      const failed = current.slice(lastUserIndex + 1).some((message) => message.role === "assistant" && message.error);
      return () =>
        runTurn(
          current.slice(0, lastUserIndex),
          question,
          failed ? "retry" : "regenerate",
          current.slice(lastUserIndex + 1),
        );
    });
  }, [bookId, startTurn, runTurn]);

  const edit = useCallback(
    (messageId: string, text: string) => {
      // What is about to be asked comes first; then this is not the last question.
      if (conversationRuntime.isWaited(bookId)) return false;
      const original = messagesRef.current.findLast((message) => message.role === "user");
      if (!original || original.id !== messageId) return false;
      const trimmed = text.trim();
      if (!trimmed && !original.attachments?.length) return false;
      // A new id, not the old one with new text: the store persists a
      // transcript as appends and removals by id, so the edited turn must be
      // a new message for the original (and its reply) to be removed.
      const edited: ChatMessage = {
        ...original,
        id: crypto.randomUUID(),
        content: trimmed,
        createdAt: new Date().toISOString(),
      };
      return startTurn((current) => {
        const index = current.findLastIndex((message) => message.role === "user");
        // While it waited the original may have been deleted, or a question of
        // another device come after it. What the reader wrote is asked all the
        // same, after what is there now.
        if (current[index]?.id !== messageId) return () => runTurn(current, edited, "regenerate");
        return () => runTurn(current.slice(0, index), edited, "regenerate", current.slice(index));
      });
    },
    [bookId, startTurn, runTurn],
  );

  const retrySave = useCallback(() => {
    const pending = liveTurns.get(bookId)?.unsaved;
    if (!pending || liveTurns.running(bookId) || !conversationRuntime.canStart(bookId)) return;
    const work = saveConversation(bookId, [...pending.messages], causalActor("user")).then(
      () => liveTurns.saved(bookId, null),
      (error: unknown) => {
        // What was deleted meanwhile has already left it.
        const unsaved = liveTurns.get(bookId)?.unsaved;
        liveTurns.saved(bookId, unsaved ? { ...unsaved, error } : null);
      },
    );
    // Tracked like a turn: nothing else starts, and a clear waits, until it settles.
    conversationRuntime.track(bookId, () => {}, work);
  }, [bookId]);

  const stop = useCallback(() => {
    liveTurns.running(bookId)?.stop(causalActor("user"));
  }, [bookId]);

  const clear = useCallback(async () => {
    const source = causalActor("user"),
      owner = bindingRef.current;
    await conversationCommands(source).clear({ kind: thread, id: bookId });
    if (mountedIdRef.current === bookId && bindingRef.current === owner) setMessages([], source);
  }, [bookId, thread, setMessages]);

  return {
    messages: shownMessages,
    isLoading,
    loadFailure: loadFailure?.id === bookId ? loadFailure.error : null,
    retryLoad,
    saveFailure,
    retrySave,
    isStreaming,
    streamingParts,
    streamingId,
    status,
    send,
    retry,
    edit,
    stop,
    clear,
  };
}
