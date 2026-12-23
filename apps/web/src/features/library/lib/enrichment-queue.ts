import {
  actorFromEvent,
  causalActor,
  copyEventCause,
  mergeEventCauses,
  stampEventCause,
  type DomainActor,
} from "@/platform/domain-actor";
import { errorCode, type BookEnrichmentJob } from "@read-aware/core";

export type EnrichmentRequest = {
  bookId: string;
  cover: boolean;
  metadata: boolean;
  /** The file's descriptive fields need extracting (docs/features/book-metadata.md). */
  fields?: boolean;
  /** Nobody waits for it (a pass over the whole library): it runs once nothing else is queued. */
  idle?: boolean;
  origin?: DomainActor;
};
export type EnrichmentOutcome = { reason: BookEnrichmentJob["reason"] };
type Work = (request: EnrichmentRequest) => Promise<EnrichmentOutcome>;
type Entry = { request: EnrichmentRequest; job: BookEnrichmentJob; done: Promise<BookEnrichmentJob> };
type Queued = { entry: Entry; start: () => Promise<void> };

/** Finished jobs kept for `snapshot`; what still has to run is never dropped. */
const FINISHED_LIMIT = 256;

const idle = (): BookEnrichmentJob => ({
  phase: "idle",
  startedAt: null,
  finishedAt: null,
  errorCode: null,
  reason: null,
});

/**
 * One background parser at a time, over as many books as the library has.
 * Open readers may reuse their already-parsed book immediately.
 */
export class EnrichmentQueue {
  private entries = new Map<string, Entry>();
  /** Books whose job is over, oldest first. */
  private finished = new Set<string>();
  private waiting: Queued[] = [];
  private waitingIdle: Queued[] = [];
  private draining = false;
  private listeners = new Set<(bookId: string, source: object) => void>();
  observe(handler: (bookId: string, source: object) => void): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }
  private changed(entry: Entry) {
    stampEventCause(entry.job, entry.request.origin);
    const source = copyEventCause(entry.job, { ...entry.job });
    for (const listener of this.listeners) {
      try {
        listener(entry.request.bookId, source);
      } catch (error) {
        this.report(error);
      }
    }
  }
  constructor(
    private run: Work,
    private report: (error: unknown) => void,
    private now = Date.now,
  ) {}

  snapshot(bookId: string): BookEnrichmentJob {
    const state = this.entries.get(bookId)?.job ?? stampEventCause(idle());
    return copyEventCause(state, { ...state });
  }

  enqueue(request: EnrichmentRequest, work = this.run, alreadyParsed = false): Entry {
    const existing = this.entries.get(request.bookId);
    if (existing && (existing.job.phase === "queued" || existing.job.phase === "running")) {
      if (existing.job.phase === "queued") this.join(existing, request);
      return existing;
    }
    const accepted = { ...request, origin: causalActor(request.origin ?? "system") },
      job: BookEnrichmentJob = { ...idle(), phase: "queued" };
    const settled = Promise.withResolvers<BookEnrichmentJob>();
    const entry: Entry = { request: accepted, job, done: settled.promise };
    const start = async () => {
      job.phase = "running";
      job.startedAt = this.now();
      this.changed(entry);
      try {
        const result = await work(accepted);
        job.reason = result.reason;
        job.phase = result.reason ? "skipped" : "completed";
      } catch (error) {
        job.phase = "failed";
        job.errorCode = errorCode(error) ?? "internal";
        this.report(error);
      } finally {
        job.finishedAt = this.now();
        this.retire(request.bookId);
        this.changed(entry);
      }
      settled.resolve(copyEventCause(job, { ...job }));
    };
    this.finished.delete(request.bookId);
    this.entries.set(request.bookId, entry);
    // Either way the job starts after this call returned: its caller sees it queued.
    if (alreadyParsed) queueMicrotask(() => void start());
    else {
      (accepted.idle ? this.waitingIdle : this.waiting).push({ entry, start });
      if (!this.draining) {
        this.draining = true;
        queueMicrotask(() => void this.drain());
      }
    }
    this.changed(entry);
    return entry;
  }

  /** Folds a request into the job already waiting for the same book. */
  private join(entry: Entry, request: EnrichmentRequest): void {
    const waiting = entry.request;
    if (waiting.idle && !request.idle) {
      waiting.idle = false;
      const at = this.waitingIdle.findIndex((queued) => queued.entry === entry);
      if (at >= 0) this.waiting.push(...this.waitingIdle.splice(at, 1));
    }
    const expanded =
      (request.cover && !waiting.cover) ||
      (request.metadata && !waiting.metadata) ||
      (Boolean(request.fields) && !waiting.fields);
    if (!expanded) return;
    waiting.origin = actorFromEvent(
      mergeEventCauses(
        [stampEventCause({}, waiting.origin), stampEventCause({}, causalActor(request.origin ?? "system"))],
        {},
      ),
    );
    waiting.cover ||= request.cover;
    waiting.metadata ||= request.metadata;
    waiting.fields ||= request.fields;
    this.changed(entry);
  }

  /** `start` reports its own failures and never rejects, so neither does this. */
  private async drain(): Promise<void> {
    for (;;) {
      const next = this.waiting.shift() ?? this.waitingIdle.shift();
      if (!next) break;
      await next.start();
    }
    this.draining = false;
  }

  private retire(bookId: string): void {
    this.finished.add(bookId);
    for (const oldest of this.finished) {
      if (this.finished.size <= FINISHED_LIMIT) break;
      this.finished.delete(oldest);
      this.entries.delete(oldest);
    }
  }
}
