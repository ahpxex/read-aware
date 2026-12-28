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
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { errorCode } from "@read-aware/core";
import { describeError, useTranslation, type ErrorDescription } from "@/i18n";
import { onAppEvent } from "@/platform/app-events";
import { createLogger } from "@/platform/logger";
import { conversationCommands, conversationRuntime } from "@/domain/conversation-control";
import { appendStreamChunk, finalizeParts, partsText } from "../lib/chat-stream";
import { getChatTransport } from "../lib/chat-transport";
import type { ChatAssistantPart, ChatAttachment, ChatMessage, ChatReadingCursor } from "../lib/chat-types";
import { loadConversation, saveConversation } from "../lib/conversation-store";
import { liveTurns, type ConversationTurnState, type LiveTurn, type UnsavedTranscript } from "../lib/live-turns";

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
   * marked as not saved, until a save succeeds.
   */
  saveFailure: ErrorDescription | null;
  /** Save what `saveFailure` left unsaved again. */
  retrySave: () => void;
  isStreaming: boolean;
  /** The assistant turn assembled so far — prose, thinking and tool steps in order. */
  streamingParts: ChatAssistantPart[];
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
  const [messages, setMessages, messagesSource] = useConversationValue<ChatMessage[]>([], bookId);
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
  const status = turnState?.turn?.status ?? null;
  // What the last turn could not save is what the conversation shows, and
  // what the next turn builds on (its save then carries it to the store).
  const unsaved = turnState?.unsaved ?? null;
  const shownMessages = unsaved ? (unsaved.messages as ChatMessage[]) : messages;
  const saveFailure = useMemo(() => (unsaved ? describeError(unsaved.error) : null), [unsaved]);

  // Latest shown messages, reachable synchronously inside the async turn.
  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = shownMessages;
  // Deferred sync reload; a ref because the app-event handler and the turn's
  // end both need the value synchronously.
  const pendingReloadRef = useRef<object | null>(null);
  const reloadRevision = useRef(0);
  // Which conversation the hook is currently mounted on — a reload resolving
  // after the user switched books must not paint the old transcript.
  const mountedIdRef = useRef(bookId);
  mountedIdRef.current = bookId;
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
        setMessages(loaded, source);
        setIsLoading(false, source);
      })
      .catch((error) => {
        if (!alive) return;
        log.warn("Conversation load failed", error);
        setLoadFailure({ id: bookId, error: describeError(error) });
      });
    return () => {
      alive = false;
    };
  }, [active, bookId, thread, loadRequest, setMessages, setIsLoading]);

  /**
   * Re-read the persisted transcript (a sync pull may have merged peer
   * messages underneath this conversation; loading also re-baselines the
   * store's event diff). Skipped while a turn is in flight — swapping the
   * transcript under a streaming reply would race its final persist — and
   * while a turn's messages wait to be saved (the store's transcript would
   * replace them, and its baseline would turn their save into removals of
   * whatever the store gained meanwhile). Re-checked when the load resolves,
   * since a turn may have started meanwhile; deferred reloads run when the
   * turn ends or its messages are saved.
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
      const waiting = (id: string) => !!liveTurns.running(id) || !!liveTurns.get(id)?.unsaved;
      if (waiting(mountedIdRef.current)) return;
      const id = mountedIdRef.current,
        owner = bindingRef.current;
      void loadConversation(id)
        .then((loaded) => {
          if (mountedIdRef.current !== id || bindingRef.current !== owner || revision !== reloadRevision.current)
            return;
          if (waiting(id)) return;
          pendingReloadRef.current = null;
          setMessages(loaded, source);
        })
        .catch((error) => log.warn("Conversation refresh failed", error));
    },
    [setMessages],
  );

  const reloadRef = useRef(reloadFromStore);
  reloadRef.current = reloadFromStore;
  useEffect(
    () => onAppEvent("conversations-changed", (event) => reloadFromStore(actorFromEvent(event))),
    [reloadFromStore],
  );

  // When this conversation's turn ends, a view that did not send it (it was
  // sent from a view since unmounted) reloads the transcript the turn
  // committed, as does the sending view when a sync pull landed meanwhile.
  const lastTurnRef = useRef<{ id: string; turn: LiveTurn } | null>(null);
  useEffect(() => {
    const running = turnState?.turn ?? null;
    const last = lastTurnRef.current;
    lastTurnRef.current = running ? { id: bookId, turn: running } : null;
    if (running || !turnState?.committed || last?.id !== bookId) return;
    if (last.turn.owner === bindingRef.current && !pendingReloadRef.current) return;
    const source = actorFromEvent(turnState.streaming);
    void turnState.committed
      .then(() => reloadRef.current(source))
      .catch((error) => log.warn("Conversation reload after a turn failed", error));
  }, [bookId, turnState]);

  // Once what a turn left unsaved is on disk, a reload deferred meanwhile runs.
  const unsavedRef = useRef<UnsavedTranscript | null>(null);
  useEffect(() => {
    const was = unsavedRef.current;
    unsavedRef.current = unsaved;
    const pending = pendingReloadRef.current;
    if (was && !unsaved && !turnState?.turn && pending) reloadRef.current(actorFromEvent(pending));
  }, [unsaved, turnState]);

  const persist = useCallback(
    (next: ChatMessage[], source: DomainActor, owner = bindingRef.current) => {
      if (mountedIdRef.current === bookId && bindingRef.current === owner) setMessages(next, source);
      return saveConversation(bookId, next, source);
    },
    [bookId, setMessages],
  );

  /**
   * The shared turn body: persist the user turn, stream the reply, commit the
   * assistant message. Regeneration rebuilds from the persisted transcript;
   * failure retry replays completed presentation and resumes the model step.
   */
  const runTurn = useCallback(
    (history: ChatMessage[], userMessage: ChatMessage, mode?: "retry" | "regenerate") => {
      const source = causalActor("user"),
        owner = bindingRef.current;
      let completionSource = source;
      const withUser = [...history, userMessage];
      const persisted = persist(withUser, source, owner);

      const controller = new AbortController();
      const stop = (origin: DomainActor) => {
        if (controller.signal.aborted) return;
        completionSource = actorFromEvent(
          mergeEventCauses([stampEventCause({}, source), stampEventCause({}, causalActor(origin))], {}),
        );
        controller.abort();
      };
      let live = liveTurns.start(bookId, { parts: [], status: null, stop, owner }, source);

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
          let committed: Promise<void> = Promise.resolve();
          let assistantMessage: ChatMessage | null = null;
          if (content || hasStructuredOutput || failure) {
            assistantMessage = {
              id: crypto.randomUUID(),
              role: "assistant",
              content,
              createdAt: new Date().toISOString(),
              parts: parts.length > 0 ? parts : undefined,
              error: failure ?? undefined,
              errorCode: failure ? failureCode : undefined,
            };
            committed = persist([...withUser, assistantMessage], completionSource, owner);
          }
          // Ends in the same tick as the sending view's committed messages, so
          // it never shows the reply twice; other views reload once it is on
          // disk (see the turn-end effect above).
          liveTurns.end(bookId, live, completionSource, committed);
          // What the turn shows must reach the store; the store already logged
          // a save it refused. A failed turn's row says it failed and its retry
          // sends the turn again; anything else stays on screen marked as not
          // saved, until it is saved (see `retrySave`).
          const shown = assistantMessage ? [...withUser, assistantMessage] : withUser;
          await (assistantMessage ? committed : persisted).catch((error: unknown) => {
            if (!failure) liveTurns.keepUnsaved(bookId, committed, { messages: shown, error });
          });
        }
      })();
      conversationRuntime.track(bookId, stop, work);
    },
    [bookId, bookTitle, thread, persist, t],
  );

  /**
   * Starts the turn `begin` builds from the transcript then shown, now or once
   * the last turn's save has settled. A reply is on screen, with its Send,
   * Regenerate and Edit, before the store has taken it; a turn started in
   * between would save against a transcript the store does not hold yet, so
   * the reader's request waits for that save instead of being refused. It is
   * refused while a turn runs or the conversation is being cleared, and when
   * the transcript it was asked on has changed by the time it could start.
   */
  const startTurn = useCallback(
    (begin: (current: ChatMessage[]) => (() => void) | null): boolean => {
      if (isLoading || liveTurns.running(bookId) || conversationRuntime.isControlling(bookId)) return false;
      const asked = messagesRef.current;
      const start = begin(asked);
      if (!start) return false;
      if (conversationRuntime.canStart(bookId)) {
        start();
        return true;
      }
      void conversationRuntime.settled(bookId).then(() => {
        // Another turn, a clear or a reload got there first: what was asked no longer applies.
        if (liveTurns.running(bookId) || !conversationRuntime.canStart(bookId)) return;
        const current = messagesRef.current;
        if (current.length === asked.length && current.every((message, index) => message.id === asked[index]?.id))
          begin(current)?.();
      });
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

  const retry = useCallback(
    () =>
      startTurn((current) => {
        const lastUserIndex = current.findLastIndex((message) => message.role === "user");
        if (lastUserIndex < 0) return null;
        // Same user message object — id, attachments and timestamp preserved.
        const failed = current
          .slice(lastUserIndex + 1)
          .some((message) => message.role === "assistant" && message.error);
        return () => runTurn(current.slice(0, lastUserIndex), current[lastUserIndex]!, failed ? "retry" : "regenerate");
      }),
    [startTurn, runTurn],
  );

  const edit = useCallback(
    (messageId: string, text: string) =>
      startTurn((current) => {
        const index = current.findLastIndex((message) => message.role === "user");
        const original = current[index];
        if (!original || original.id !== messageId) return null;
        const trimmed = text.trim();
        if (!trimmed && !original.attachments?.length) return null;
        // A new id, not the old one with new text: the store persists a
        // transcript as appends and removals by id, so the edited turn must be
        // a new message for the original (and its reply) to be removed.
        const edited: ChatMessage = {
          ...original,
          id: crypto.randomUUID(),
          content: trimmed,
          createdAt: new Date().toISOString(),
        };
        return () => runTurn(current.slice(0, index), edited, "regenerate");
      }),
    [startTurn, runTurn],
  );

  const retrySave = useCallback(() => {
    const pending = liveTurns.get(bookId)?.unsaved;
    if (!pending || liveTurns.running(bookId) || !conversationRuntime.canStart(bookId)) return;
    const messages = [...pending.messages];
    const work = persist(messages, causalActor("user")).then(
      () => liveTurns.settleUnsaved(bookId, pending, null),
      (error: unknown) => liveTurns.settleUnsaved(bookId, pending, { messages, error }),
    );
    // Tracked like a turn: nothing else starts, and a clear waits, until it settles.
    conversationRuntime.track(bookId, () => {}, work);
  }, [bookId, persist]);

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
    status,
    send,
    retry,
    edit,
    stop,
    clear,
  };
}
