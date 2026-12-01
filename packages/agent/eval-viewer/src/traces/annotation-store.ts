/**
 * The annotations as the page sees them: the saved file plus the annotator's
 * unsaved edits, with a save status per trace. Components read it through
 * `useSyncExternalStore`; edits apply locally at once and are saved behind.
 *
 * Saving: a verdict or exclusion change is sent right away; typing in the note
 * is sent after a pause. Each trace has at most one request in flight, and an
 * edit made meanwhile is sent when it returns, so saves to one trace never
 * overtake each other. `flush` sends everything pending now (on navigation,
 * when the page is hidden or closed), so moving fast loses nothing.
 */
import type { TraceAnnotation, TraceAnnotationInput } from "../../../src/evals/trace-annotations";

export type SaveStatus = "saved" | "pending" | "saving" | "error";

export interface AnnotationSnapshot {
  annotations: ReadonlyMap<string, TraceAnnotation>;
  status: ReadonlyMap<string, SaveStatus>;
  /** The last failed save's message, per trace, until it saves. */
  errors: ReadonlyMap<string, string>;
}

/** Persists one annotation; returns what the server stored (null: removed). */
export type SaveAnnotation = (
  input: TraceAnnotationInput,
  options: { keepalive: boolean },
) => Promise<TraceAnnotation | null>;

export const NOTE_SAVE_DELAY_MS = 700;

type Edit = Partial<Pick<TraceAnnotation, "verdict" | "note" | "exclusion">>;

export class AnnotationStore {
  #snapshot: AnnotationSnapshot;
  readonly #listeners = new Set<() => void>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #inFlight = new Set<string>();
  /** Traces edited since their last request was sent. */
  readonly #dirty = new Set<string>();

  constructor(
    initial: Record<string, TraceAnnotation>,
    private readonly save: SaveAnnotation,
    private readonly noteDelayMs = NOTE_SAVE_DELAY_MS,
  ) {
    this.#snapshot = { annotations: new Map(Object.entries(initial)), status: new Map(), errors: new Map() };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): AnnotationSnapshot => this.#snapshot;

  get(traceId: string): TraceAnnotation | undefined {
    return this.#snapshot.annotations.get(traceId);
  }

  /** Applies an edit locally and schedules its save. */
  edit(traceId: string, edit: Edit): void {
    const current = this.#snapshot.annotations.get(traceId);
    const next: TraceAnnotation = {
      traceId,
      note: current?.note ?? "",
      ...(current?.verdict ? { verdict: current.verdict } : {}),
      ...(current?.exclusion ? { exclusion: current.exclusion } : {}),
      updatedAt: current?.updatedAt ?? "",
    };
    if ("verdict" in edit) {
      if (edit.verdict) next.verdict = edit.verdict;
      else delete next.verdict;
    }
    if ("exclusion" in edit) {
      if (edit.exclusion) next.exclusion = edit.exclusion;
      else delete next.exclusion;
    }
    if (edit.note !== undefined) next.note = edit.note;
    const annotations = new Map(this.#snapshot.annotations);
    annotations.set(traceId, next);
    this.#publish({ annotations, status: withEntry(this.#snapshot.status, traceId, "pending") });
    this.#dirty.add(traceId);
    clearTimeout(this.#timers.get(traceId));
    const onlyNote = !("verdict" in edit) && !("exclusion" in edit);
    if (onlyNote)
      this.#timers.set(
        traceId,
        setTimeout(() => this.#send(traceId, false), this.noteDelayMs),
      );
    else this.#send(traceId, false);
  }

  /** Sends every pending edit now. `keepalive` lets the requests outlive a closing page. */
  flush(keepalive = false): void {
    for (const traceId of [...this.#dirty]) this.#send(traceId, keepalive);
  }

  /** Retries a failed save. */
  retry(traceId: string): void {
    this.#send(traceId, false);
  }

  get hasUnsaved(): boolean {
    return this.#dirty.size > 0 || this.#inFlight.size > 0;
  }

  #send(traceId: string, keepalive: boolean): void {
    clearTimeout(this.#timers.get(traceId));
    this.#timers.delete(traceId);
    if (!this.#dirty.has(traceId) || this.#inFlight.has(traceId)) return;
    const annotation = this.#snapshot.annotations.get(traceId);
    this.#dirty.delete(traceId);
    this.#inFlight.add(traceId);
    this.#publish({ status: withEntry(this.#snapshot.status, traceId, "saving") });
    const input: TraceAnnotationInput = {
      traceId,
      note: annotation?.note ?? "",
      ...(annotation?.verdict ? { verdict: annotation.verdict } : {}),
      ...(annotation?.exclusion ? { exclusion: annotation.exclusion } : {}),
    };
    this.save(input, { keepalive }).then(
      (stored) => {
        this.#inFlight.delete(traceId);
        if (this.#dirty.has(traceId)) {
          // Edited while saving: the newer edit goes out now and decides what is stored.
          this.#send(traceId, false);
          return;
        }
        const annotations = new Map(this.#snapshot.annotations);
        if (stored) annotations.set(traceId, stored);
        else annotations.delete(traceId);
        this.#publish({
          annotations,
          status: withEntry(this.#snapshot.status, traceId, "saved"),
          errors: withoutEntry(this.#snapshot.errors, traceId),
        });
      },
      (error: unknown) => {
        this.#inFlight.delete(traceId);
        // The edit stays local and marked unsaved; the page shows the failure with a retry.
        console.error("[traces] saving annotation failed", traceId, error);
        if (this.#dirty.has(traceId)) {
          this.#send(traceId, false);
          return;
        }
        // Still unsaved: the next flush, edit or retry sends it again.
        this.#dirty.add(traceId);
        this.#publish({
          status: withEntry(this.#snapshot.status, traceId, "error"),
          errors: withEntry(this.#snapshot.errors, traceId, error instanceof Error ? error.message : String(error)),
        });
      },
    );
  }

  #publish(patch: Partial<AnnotationSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...patch };
    for (const listener of this.#listeners) listener();
  }
}

function withEntry<V>(map: ReadonlyMap<string, V>, key: string, value: V): Map<string, V> {
  const next = new Map(map);
  next.set(key, value);
  return next;
}

function withoutEntry<V>(map: ReadonlyMap<string, V>, key: string): Map<string, V> {
  if (!map.has(key)) return map as Map<string, V>;
  const next = new Map(map);
  next.delete(key);
  return next;
}
