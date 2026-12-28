import { causalActor, copyEventCause, stampEventCause, type DomainActor } from "../platform/domain-actor";
import { AppError, type ConversationSessionState, type ConversationTarget } from "@read-aware/core";

/** Shared ownership of live UI turns. Clearing waits for their final persistence. */
export class ConversationRuntime {
  private sessions = new Map<string, ConversationSessionState>();
  private flights = new Map<string, Set<{ abort(source: DomainActor): void; done: Promise<void> }>>();
  /** The clear or stop at work in a conversation. */
  private controls = new Map<string, Promise<void>>();
  /** How often a conversation was stopped or cleared. */
  private halts = new Map<string, number>();
  /** How many starts wait in a conversation (`whenFree`). */
  private waits = new Map<string, number>();
  private listeners = new Set<(source: object) => void>();
  revision = 0;
  private source = stampEventCause({}, "system");
  provenance() {
    return copyEventCause(this.source, {});
  }
  constructor(private report: (error: unknown) => void) {}
  snapshot() {
    return [...this.sessions.values()].map((state) => ({ ...state }));
  }
  observe(handler: (source: object) => void) {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }
  changed(origin: DomainActor = "system") {
    const source = (this.source = stampEventCause({}, causalActor(origin)));
    this.revision++;
    for (const handler of this.listeners) {
      try {
        handler(source);
      } catch (error) {
        this.report(error);
      }
    }
  }
  bind(target: ConversationTarget, origin: DomainActor = "system") {
    origin = causalActor(origin);
    const state = { ...target, sessionId: crypto.randomUUID(), loading: true, streaming: false, messageCount: 0 };
    this.sessions.set(target.id, state);
    this.changed(origin);
    return {
      update: (
        next: Pick<ConversationSessionState, "loading" | "streaming" | "messageCount">,
        source: DomainActor = "system",
      ) => {
        if (this.sessions.get(target.id) !== state) return;
        if (
          state.loading === next.loading &&
          state.streaming === next.streaming &&
          state.messageCount === next.messageCount
        )
          return;
        Object.assign(state, next);
        this.changed(source);
      },
      dispose: (source: DomainActor = "system") => {
        if (this.sessions.get(target.id) === state) {
          this.sessions.delete(target.id);
          this.changed(source);
        }
      },
    };
  }
  canStart(id: string) {
    return !this.controls.has(id) && !this.flights.get(id)?.size;
  }
  /**
   * Runs `start` as soon as nothing is in flight in `id` and no clear or stop
   * is at work: at once if that is now. Those that wait run in the order they
   * came, each after what the one before it set off.
   */
  async whenFree(id: string, start: () => void): Promise<void> {
    if (this.canStart(id)) return start();
    this.waits.set(id, (this.waits.get(id) ?? 0) + 1);
    do {
      const flights = [...(this.flights.get(id) ?? [])].map((flight) => flight.done);
      await Promise.allSettled([...flights, this.controls.get(id)]);
    } while (!this.canStart(id));
    const left = this.waits.get(id)! - 1;
    if (left) this.waits.set(id, left);
    else this.waits.delete(id);
    start();
  }
  /** Something waits to start in `id`. */
  isWaited(id: string): boolean {
    return this.waits.has(id);
  }
  /** Changes when `id` is stopped or cleared: what was waiting to start in it no longer applies. */
  haltCount(id: string): number {
    return this.halts.get(id) ?? 0;
  }
  isControlling(id: string) {
    return this.controls.has(id);
  }
  track(id: string, abort: (source: DomainActor) => void, done: Promise<void>) {
    const set = this.flights.get(id) ?? new Set(),
      flight = { abort, done };
    set.add(flight);
    this.flights.set(id, set);
    const release = () => {
      set.delete(flight);
      if (!set.size) this.flights.delete(id);
    };
    void done.then(release, (error) => {
      release();
      this.report(error);
    });
  }
  async quiesce<T>(
    id: string,
    action: () => Promise<T>,
    signal?: AbortSignal,
    origin: DomainActor = "system",
  ): Promise<T> {
    origin = causalActor(origin);
    signal?.throwIfAborted();
    if (this.controls.has(id)) throw new AppError("ui/unavailable", "Conversation control is already in progress");
    const control = Promise.withResolvers<void>();
    this.controls.set(id, control.promise);
    this.halts.set(id, this.haltCount(id) + 1);
    try {
      const flights = [...(this.flights.get(id) ?? [])];
      for (const flight of flights) flight.abort(origin);
      await Promise.all(flights.map((flight) => flight.done));
      signal?.throwIfAborted();
      return await action();
    } finally {
      this.controls.delete(id);
      control.resolve();
      this.changed(origin);
    }
  }
}
