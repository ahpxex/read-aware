import { stampEventCause, type DomainActor } from "@/platform/domain-actor";
import type { ChatAssistantPart, ChatMessage } from "./chat-types";

/**
 * Whether a conversation has a turn running, stamped with the cause of the
 * change: the reader's send when it starts, the completion (or the stop) when
 * it ends. A conversation's session publishes its streaming flag with it.
 */
export type TurnStreaming = Readonly<{ value: boolean; id: string }>;

/** A running turn as its conversation's views show it. */
export type LiveTurn = Readonly<{
  /** The assistant reply assembled so far: prose, thinking and tool steps in order. */
  parts: readonly ChatAssistantPart[];
  /** Human-readable progress from the transport (e.g. "Thinking…"). */
  status: string | null;
  stop: (source: DomainActor) => void;
  /** The id of the question it answers. */
  question: string;
  /** The id the reply is saved under, and is known by on screen from its first word. */
  reply: string;
}>;

/**
 * What a turn put on screen that the store did not take (the save failed):
 * shown as it is, marked as not saved, until a save of it succeeds, the next
 * turn carries it into its own save, or the conversation is cleared.
 */
export type UnsavedTranscript = Readonly<{ messages: readonly ChatMessage[]; error: unknown }>;

export type ConversationTurnState = Readonly<{
  streaming: TurnStreaming;
  turn: LiveTurn | null;
  /**
   * What the conversation says while a turn holds it: up to its question
   * while it runs, with its reply until that is saved. Every view shows this,
   * whichever one sent the turn; null when the store has it all.
   */
  transcript: readonly ChatMessage[] | null;
  /** The transcript the last turn left unsaved, if its save failed. */
  unsaved: UnsavedTranscript | null;
}>;

/** Returns the messages an undone delete took to a transcript, each to its place. */
export type PutBack = (messages: readonly ChatMessage[]) => ChatMessage[];

/**
 * The running turn of each conversation, kept outside the views that show it.
 * A turn belongs to its conversation, not to the view it was sent from: the
 * agent may open a book and so replace the Agent page while it is still
 * answering, and the reader may leave a conversation and come back to it.
 * Neither stops the turn. Only a stop, or a clear or delete that quiesces the
 * conversation, does; the turn then commits what it has as before.
 */
export class LiveTurns {
  private states = new Map<string, ConversationTurnState>();
  private listeners = new Map<string, Set<() => void>>();
  private left = new Map<string, readonly ChatMessage[]>();
  private showing = new Map<string, Set<(putBack: PutBack) => void>>();

  get(id: string): ConversationTurnState | undefined {
    return this.states.get(id);
  }

  running(id: string): LiveTurn | null {
    return this.states.get(id)?.turn ?? null;
  }

  subscribe(id: string, listener: () => void): () => void {
    const set = this.listeners.get(id) ?? new Set();
    set.add(listener);
    this.listeners.set(id, set);
    return () => {
      set.delete(listener);
      if (!set.size && this.listeners.get(id) === set) this.listeners.delete(id);
    };
  }

  start(id: string, turn: LiveTurn, source: DomainActor, transcript: readonly ChatMessage[]): LiveTurn {
    this.publish(id, {
      streaming: stampEventCause({ value: true, id }, source),
      turn,
      transcript,
      unsaved: null,
    });
    return turn;
  }

  /** Progress of `turn`; ignored once a newer turn or its own end replaced it. */
  update(id: string, turn: LiveTurn, patch: Partial<Pick<LiveTurn, "parts" | "status">>): LiveTurn {
    const state = this.states.get(id);
    if (state?.turn !== turn) return turn;
    const next = { ...turn, ...patch };
    this.publish(id, { ...state, turn: next });
    return next;
  }

  /** The turn is over; `transcript` is on screen, its save still out. */
  end(id: string, turn: LiveTurn, source: DomainActor, transcript: readonly ChatMessage[]): void {
    if (this.states.get(id)?.turn !== turn) return;
    this.left.set(id, transcript);
    this.publish(id, {
      streaming: stampEventCause({ value: false, id }, source),
      turn: null,
      transcript,
      unsaved: null,
    });
  }

  /** The transcript the last turn left, saved or not: what the next one builds on when no view shows it. */
  last(id: string): readonly ChatMessage[] | null {
    return this.left.get(id) ?? null;
  }

  /** The ended turn's save settled: its transcript is stored, or stays as `unsaved`. */
  saved(id: string, unsaved: UnsavedTranscript | null): void {
    const state = this.states.get(id);
    if (state && !state.turn) this.publish(id, { ...state, transcript: null, unsaved });
  }

  /** What `id` shows in place of what the store holds, while there is something. */
  held(id: string): readonly ChatMessage[] | null {
    const state = this.states.get(id);
    return state?.unsaved?.messages ?? state?.transcript ?? null;
  }

  /**
   * Messages were deleted beside the chat: they leave what is held here too.
   * Nothing is unsaved any more once the store has had all that is left, and
   * an answer to a question that is gone has nowhere to go: its turn stops.
   */
  removeMessages(
    id: string,
    removed: ReadonlySet<string>,
    source: DomainActor,
    isStored: (messages: readonly ChatMessage[]) => boolean,
  ): void {
    const state = this.states.get(id);
    if (!state) return;
    const left = (messages: readonly ChatMessage[]) => messages.filter((message) => !removed.has(message.id));
    const unsaved = state.unsaved && { ...state.unsaved, messages: left(state.unsaved.messages) };
    this.publish(id, {
      ...state,
      transcript: state.transcript && left(state.transcript),
      unsaved: unsaved && isStored(unsaved.messages) ? null : unsaved,
    });
    if (state.turn && removed.has(state.turn.question)) state.turn.stop(source);
  }

  /** Tells a view that shows `id` when a delete is undone: what it shows takes the messages back at once. */
  onRestored(id: string, listener: (putBack: PutBack) => void): () => void {
    const set = this.showing.get(id) ?? new Set();
    set.add(listener);
    this.showing.set(id, set);
    return () => {
      set.delete(listener);
      if (!set.size && this.showing.get(id) === set) this.showing.delete(id);
    };
  }

  /** A delete was undone: `putBack` returns the messages it took to what is held here, and to the views. */
  restoreMessages(id: string, putBack: PutBack): void {
    for (const listener of [...(this.showing.get(id) ?? [])]) listener(putBack);
    const left = this.left.get(id);
    if (left) this.left.set(id, putBack(left));
    const state = this.states.get(id);
    if (!state?.transcript && !state?.unsaved) return;
    this.publish(id, {
      ...state,
      transcript: state.transcript && putBack(state.transcript),
      unsaved: state.unsaved && { ...state.unsaved, messages: putBack(state.unsaved.messages) },
    });
  }

  /** The conversation was cleared: nothing it showed is waiting to be saved. */
  discardUnsaved(id: string): void {
    this.left.delete(id);
    const state = this.states.get(id);
    if (state?.unsaved) this.publish(id, { ...state, unsaved: null });
  }

  private publish(id: string, state: ConversationTurnState): void {
    this.states.set(id, state);
    for (const listener of [...(this.listeners.get(id) ?? [])]) listener();
  }
}

export const liveTurns = new LiveTurns();
