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
  /** The view session that started it; another view reloads the transcript when it ends. */
  owner: object | null;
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
  /** Once the turn has ended: settles when what it committed is on disk. */
  committed: Promise<void> | null;
  /** The transcript the last turn left unsaved, if its save failed. */
  unsaved: UnsavedTranscript | null;
}>;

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

  start(id: string, turn: LiveTurn, source: DomainActor): LiveTurn {
    this.publish(id, {
      streaming: stampEventCause({ value: true, id }, source),
      turn,
      committed: null,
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

  end(id: string, turn: LiveTurn, source: DomainActor, committed: Promise<void>): void {
    if (this.states.get(id)?.turn !== turn) return;
    this.publish(id, {
      streaming: stampEventCause({ value: false, id }, source),
      turn: null,
      committed,
      unsaved: null,
    });
  }

  /**
   * The turn that ended with `committed` could not save `unsaved`; ignored
   * once a newer turn has started.
   */
  keepUnsaved(id: string, committed: Promise<void>, unsaved: UnsavedTranscript): void {
    const state = this.states.get(id);
    if (!state || state.turn || state.committed !== committed) return;
    this.publish(id, { ...state, unsaved });
  }

  /** A save of `unsaved` settled: `next` is what is still unsaved (null once on disk). */
  settleUnsaved(id: string, unsaved: UnsavedTranscript, next: UnsavedTranscript | null): void {
    const state = this.states.get(id);
    if (state?.unsaved !== unsaved) return;
    this.publish(id, { ...state, unsaved: next });
  }

  /** The conversation was cleared: nothing it showed is waiting to be saved. */
  discardUnsaved(id: string): void {
    const state = this.states.get(id);
    if (state?.unsaved) this.publish(id, { ...state, unsaved: null });
  }

  private publish(id: string, state: ConversationTurnState): void {
    this.states.set(id, state);
    for (const listener of [...(this.listeners.get(id) ?? [])]) listener();
  }
}

export const liveTurns = new LiveTurns();
