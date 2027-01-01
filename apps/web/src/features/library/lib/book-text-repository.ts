import {
  AppError,
  errorCode,
  assertOperationConditions,
  type BookTextLocation,
  type ChapterHit,
  type ChapterLayout,
  type OperationCondition,
  type BookTextPriority,
  type BookTextWaitReason,
  type BookTextSnapshot,
  type ShelfTextSearchResult,
} from "@read-aware/core";
import type { ChapterMap, FoliateBook } from "@/features/reader/lib/foliate-engine";
import { extractBookText, type ExtractionStore } from "./book-text-extraction";
import { locateInSection, sectionSources, sectionSpansOf } from "./book-text-layout";
import {
  snapshotFromRun,
  textComplete,
  type ChapterMeta,
  type ChapterSource,
  type NavigationItem,
  type TextRun,
} from "./book-text-record";
import type {
  BookTextSearchInput,
  BookTextStorage,
  SearchCandidates,
  SearchCandidatesInput,
  ShelfTextSearchInput,
} from "./book-text-storage";

import { BookTextScheduler } from "./book-text-scheduler";
import {
  actorFromEvent,
  causalActor,
  mergeEventCauses,
  stampEventCause,
  type DomainActor,
} from "@/platform/domain-actor";

export type TextSource = { contentVersion: string | null; format: string; revision?: string; available?: boolean };
export type BookTextDependencies = {
  retrievalConditions?(signal?: AbortSignal): Promise<OperationCondition[]>;
  source(bookId: string, fetchMissing: boolean): Promise<TextSource>;
  storage: BookTextStorage;
  /** The parsed book with its repaired TOC, and that book's chapter map. */
  content<T>(
    bookId: string,
    version: string,
    signal: AbortSignal,
    read: (book: FoliateBook, chapters: ChapterMap) => Promise<T>,
  ): Promise<T>;
  yieldToReader(signal: AbortSignal, waiting?: (value: boolean) => void): Promise<void>;
  warn(message: string, error: unknown): void;
  changed?(bookId: string, origin: DomainActor): void;
};

/**
 * A book's published chapters, without their text: what lists, fences and
 * locating read. Text and layouts are read per chapter, by generation.
 */
/** What `searchIndexes` finds: the locales the indexes were folded in, and the lookup of candidates. */
export type StoredSearchIndexes = {
  locales: string[];
  candidates(input: SearchCandidatesInput, signal?: AbortSignal): Promise<SearchCandidates>;
};
export type BookTextIndex = {
  bookId: string;
  contentVersion: string;
  generation: string;
  chapters: readonly ChapterMeta[];
};
type PreparedText = { index: BookTextIndex | null; state: BookTextSnapshot };
export type TextPreparationOptions = {
  /** Host-only request identity; never serialized into extracted text. */
  origin?: DomainActor;
  cancellationOrigin?(): DomainActor | undefined;
  /** Wait for physical cleanup when this request cancels the last shared lease. */
  drainOnCancel?: boolean;
  rebuild?: boolean;
  priority?(): BookTextPriority;
  scheduling?(reason: BookTextWaitReason): void;
  signal?: AbortSignal;
  progress?(snapshot: BookTextSnapshot): void;
  /** Internal request checkpoint: reset completed, so a resumed rebuild must not erase new progress. */
  onRebuildReset?(): void;
};
type Job = {
  cause: object;
  version: string;
  sourceRevision?: string;
  controller: AbortController;
  snapshot: BookTextSnapshot;
  promise: Promise<PreparedText>;
  settled: boolean;
  waitReason: BookTextWaitReason;
  consumers: Map<symbol, TextPreparationOptions>;
};

/** The longest chapter a digest reads. */
const DIGEST_CHAPTER_MAX_CHARS = 2 * 1024 * 1024;
/** Books whose chapter lists stay in memory: the few being read and asked about. */
const KEPT_INDEXES = 4;
/** Section texts kept for locating reader positions, which come in runs from the same sections. */
const KEPT_SECTIONS = 4;

const isStale = (error: unknown) => errorCode(error) === "reader/stale-location";

/** Owns extraction, durable verdicts and current-source reads. */
export class BookTextRepository {
  private jobs = new Map<string, Job>();
  private failures = new Map<string, { version: string; sourceRevision?: string; code: string }>();
  private writes = new Map<string, Promise<void>>();
  /** Published chapter lists by book, most recent last. A generation never changes once published. */
  private indexes = new Map<string, BookTextIndex>();
  /** Raw section texts by generation and section, most recent last. */
  private sectionTexts = new Map<string, string>();
  private readonly scheduler: BookTextScheduler;
  constructor(private readonly deps: BookTextDependencies) {
    this.scheduler = new BookTextScheduler(deps.yieldToReader);
  }
  private get storage(): BookTextStorage {
    return this.deps.storage;
  }
  private changed(bookId: string, origin: DomainActor): void {
    try {
      this.deps.changed?.(bookId, origin);
    } catch (error) {
      this.deps.warn("Text availability observer failed", error);
    }
  }

  private async source(bookId: string, fetchMissing = false): Promise<TextSource> {
    if (typeof bookId !== "string" || !bookId.trim())
      throw new AppError("library/invalid-input", "A book ID is required");
    return this.deps.source(bookId, fetchMissing);
  }
  /** The stored run of this source version, or null. */
  private async run(bookId: string, version: string): Promise<TextRun | null> {
    const run = await this.storage.state(bookId);
    return run?.contentVersion === version ? run : null;
  }
  private forget(bookId: string): void {
    this.indexes.delete(bookId);
    for (const key of this.sectionTexts.keys()) if (key.startsWith(`${bookId}\n`)) this.sectionTexts.delete(key);
  }
  /** The chapter list of a published run. */
  private async index(bookId: string, run: TextRun): Promise<BookTextIndex> {
    const kept = this.indexes.get(bookId);
    if (kept?.generation === run.generation) {
      this.indexes.delete(bookId);
      this.indexes.set(bookId, kept);
      return kept;
    }
    const chapters = await this.storage.chapters(bookId, run.generation);
    const index: BookTextIndex = {
      bookId,
      contentVersion: run.contentVersion,
      generation: run.generation,
      chapters: Object.freeze(chapters),
    };
    if (!this.writes.has(bookId)) {
      this.indexes.delete(bookId);
      this.indexes.set(bookId, index);
      while (this.indexes.size > KEPT_INDEXES) this.indexes.delete(this.indexes.keys().next().value!);
    }
    return index;
  }
  private async checkSource(
    bookId: string,
    version: string | null,
    signal?: AbortSignal,
    revision?: string,
  ): Promise<void> {
    signal?.throwIfAborted();
    const source = await this.source(bookId);
    if (source.contentVersion !== version || source.revision !== revision)
      throw new AppError("reader/stale-location", "Text source changed during extraction");
    signal?.throwIfAborted();
  }
  private queueWrite<T>(bookId: string, write: () => Promise<T>): Promise<T> {
    this.forget(bookId);
    const prior = this.writes.get(bookId);
    const task = (prior ?? Promise.resolve())
      .catch(() => {
        /* Prior callers receive their own write failure. */
      })
      .then(write);
    const settled = task.then(
      () => {},
      () => {
        /* The writer's caller receives this failure; the queue only orders writes. */
      },
    );
    this.writes.set(bookId, settled);
    void settled.finally(() => {
      if (this.writes.get(bookId) === settled) this.writes.delete(bookId);
    });
    return task;
  }

  async snapshot(bookId: string): Promise<BookTextSnapshot> {
    const source = await this.source(bookId);
    const base: BookTextSnapshot = {
      bookId,
      contentVersion: source.contentVersion,
      status: "unprepared",
      text: "unknown",
      chapterCount: 0,
      progress: null,
    };
    if (source.format === "virtual" && !source.contentVersion && source.available) return base;
    if (!source.contentVersion) return { ...base, status: "unavailable", errorCode: "library/content-unavailable" };
    const job = this.jobs.get(bookId);
    if (job?.version === source.contentVersion && job.sourceRevision === source.revision)
      return structuredClone(job.snapshot);
    const run = await this.run(bookId, source.contentVersion);
    await this.checkSource(bookId, source.contentVersion, undefined, source.revision);
    const state = run ? snapshotFromRun(bookId, run) : base;
    const failure = this.failures.get(bookId);
    if (failure?.version === source.contentVersion && failure.sourceRevision === source.revision)
      return {
        ...state,
        status: state.status === "partial" || state.status === "unsupported" ? state.status : "error",
        errorCode: failure.code,
      };
    return state;
  }

  /**
   * The published chapters of the current source, without starting an
   * extraction; null while it is being prepared.
   */
  async persisted(bookId: string): Promise<BookTextIndex | null> {
    const source = await this.source(bookId);
    if (!source.contentVersion) return null;
    const run = await this.run(bookId, source.contentVersion);
    await this.checkSource(bookId, source.contentVersion, undefined, source.revision);
    if (this.jobs.has(bookId) || !run || !textComplete(run)) return null;
    return this.index(bookId, run);
  }

  /**
   * Navigation stored with the book's complete text (repaired, rebuilt or
   * recovered), for the next opening. Null when the book's own needed none or
   * its text is not published.
   */
  async persistedNavigation(bookId: string): Promise<NavigationItem[] | null> {
    const source = await this.source(bookId);
    if (!source.contentVersion) return null;
    const run = await this.run(bookId, source.contentVersion);
    if (!run || !textComplete(run)) return null;
    let outline: NavigationItem[] | null;
    try {
      outline = await this.storage.outline(bookId, run.generation);
    } catch (error) {
      if (isStale(error)) return null;
      throw error;
    }
    await this.checkSource(bookId, source.contentVersion, undefined, source.revision);
    return outline;
  }

  /** The current source's chapters, extracting them first when needed. Empty while a PDF is not waited for. */
  async ensure(bookId: string, waitForPdf = false, origin?: DomainActor): Promise<BookTextIndex | null> {
    return (await this.request(bookId, waitForPdf, { origin })).index;
  }

  /**
   * Read a published chapter of the current source. A rebuild between the
   * chapter list and the read is retried once on the new generation.
   */
  async readChapter(
    bookId: string,
    chapterIndex: number,
    want: { text: boolean; layout: boolean },
    origin?: DomainActor,
    waitForPdf = false,
  ): Promise<{ meta: ChapterMeta; text?: string; layout?: ChapterLayout } | undefined> {
    for (let attempt = 0; ; attempt++) {
      const index = await this.ensure(bookId, waitForPdf, origin);
      const meta = index?.chapters[chapterIndex];
      if (!index || !meta) return undefined;
      try {
        const read = await this.storage.readChapter(bookId, index.generation, chapterIndex, want);
        if (!read) return undefined;
        return { meta, ...read };
      } catch (error) {
        if (!isStale(error) || attempt > 0) throw error;
        this.forget(bookId);
      }
    }
  }

  /** A chapter for a digest of `version`, refused when it exceeds the digest's read budget. */
  async chapter(
    bookId: string,
    index: number,
    version: string,
    signal?: AbortSignal,
    origin?: DomainActor,
  ): Promise<{ text: string; title?: string; hrefs?: string[] } | undefined> {
    const result = await this.request(bookId, true, { signal, origin });
    if (result.state.contentVersion !== version)
      throw new AppError("memory/conflict", "Chapter text belongs to another source");
    const meta = result.index?.chapters[index];
    if (!result.index || !meta) return undefined;
    if (meta.chars > DIGEST_CHAPTER_MAX_CHARS)
      throw new AppError("memory/input-budget-exceeded", "Digest chapter exceeds its read budget");
    const read = await this.storage.readChapter(bookId, result.index.generation, index, { text: true, layout: false });
    signal?.throwIfAborted();
    if (read?.text === undefined) return undefined;
    return { text: read.text, ...(meta.title === undefined ? {} : { title: meta.title }), hrefs: [...meta.hrefs] };
  }

  /** A section's raw text in a generation, kept briefly: reader positions come in runs from the same section. */
  private async sectionText(bookId: string, generation: string, sectionIndex: number): Promise<string | null> {
    const key = `${bookId}\n${generation}\n${sectionIndex}`;
    const kept = this.sectionTexts.get(key);
    if (kept !== undefined) {
      this.sectionTexts.delete(key);
      this.sectionTexts.set(key, kept);
      return kept;
    }
    const piece = await this.storage.readPiece(bookId, generation, sectionIndex);
    if (!piece) return null;
    this.sectionTexts.set(key, piece.text);
    while (this.sectionTexts.size > KEPT_SECTIONS) this.sectionTexts.delete(this.sectionTexts.keys().next().value!);
    return piece.text;
  }

  /**
   * Where a raw range [start, end) of a section lies in the published
   * chapters. Null when the text is not ready (a PDF still extracting is not
   * waited for) or no chapter holds that text.
   */
  async locate(
    bookId: string,
    contentVersion: string | undefined,
    place: (version: string) => Promise<{ sectionIndex: number; start: number; end: number } | null>,
    origin?: DomainActor,
  ): Promise<BookTextLocation | null> {
    const result = await this.request(bookId, false, { origin });
    const index = result.state.status === "ready" ? result.index : null;
    if (!index || (contentVersion && contentVersion !== index.contentVersion)) return null;
    const raw = await place(index.contentVersion);
    if (!raw) return null;
    const sources = sectionSources(index.chapters, raw.sectionIndex);
    if (!sources.length) return null;
    const text = await this.sectionText(bookId, index.generation, raw.sectionIndex);
    return text === null ? null : locateInSection(text, sources, raw.start, raw.end);
  }

  /** The raw section ranges behind a range of a published chapter's text (see `sectionSpansOf`). */
  async sectionSpans(
    bookId: string,
    range: { chapterIndex: number; start: number; end: number },
    origin?: DomainActor,
  ): Promise<{ contentVersion: string; spans: { sectionIndex: number; start: number; end: number }[] } | null> {
    const result = await this.request(bookId, false, { origin });
    const index = result.state.status === "ready" ? result.index : null;
    const chapter = index?.chapters[range.chapterIndex];
    if (!index || !chapter) return null;
    const spans = await sectionSpansOf(
      chapter,
      (sectionIndex) => this.sectionText(bookId, index.generation, sectionIndex),
      range.start,
      range.end,
    );
    return { contentVersion: index.contentVersion, spans };
  }

  /** Search the current source's chapters, extracting them first when needed. */
  async search(
    bookId: string,
    input: BookTextSearchInput,
    signal?: AbortSignal,
    origin?: DomainActor,
  ): Promise<ChapterHit[]> {
    for (let attempt = 0; ; attempt++) {
      const index = await this.ensure(bookId, false, origin);
      signal?.throwIfAborted();
      if (!index?.chapters.length) return [];
      try {
        return await this.storage.search(bookId, index.generation, input, signal);
      } catch (error) {
        if (!isStale(error) || attempt > 0) throw error;
        this.forget(bookId);
      }
    }
  }

  /**
   * The search indexes stored with a content version's sections so far,
   * finalized or not, without starting an extraction: what lets an in-book
   * search skip sections. Null when none is stored for this version.
   */
  async searchIndexes(
    bookId: string,
    version: string,
    sectionCount: number,
    signal?: AbortSignal,
  ): Promise<StoredSearchIndexes | null> {
    const run = await this.run(bookId, version);
    signal?.throwIfAborted();
    if (!run || run.sectionCount !== sectionCount) return null;
    const { generation } = run;
    const locales = await this.storage.foldLocales(bookId, generation);
    if (!locales.length) return null;
    return {
      locales,
      candidates: (input, candidateSignal) => this.storage.searchCandidates(bookId, generation, input, candidateSignal),
    };
  }

  /** Search the stored texts of the shelf, or of the books named, without starting an extraction. */
  searchShelf(input: ShelfTextSearchInput, signal?: AbortSignal): Promise<ShelfTextSearchResult> {
    return this.storage.searchShelf(input, signal);
  }

  async prepare(bookId: string, options: TextPreparationOptions = {}): Promise<BookTextSnapshot> {
    const result = await this.request(bookId, true, options);
    if (result.state.status !== "ready")
      throw new AppError("library/text-unsupported", "Derived text preparation is unsupported");
    return result.state;
  }

  /**
   * Ask for the book's text and wait for it up to `waitMs`. An extraction
   * still running then goes on, and the answer says so ("preparing"): only the
   * wait ends, as it does when `signal` aborts. A failure within the wait is
   * thrown.
   */
  async awaitText(
    bookId: string,
    waitMs: number,
    options: { signal?: AbortSignal; origin?: DomainActor } = {},
  ): Promise<BookTextSnapshot> {
    const { signal, origin } = options;
    signal?.throwIfAborted();
    const text = this.request(bookId, true, { origin });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      const ready = await Promise.race([
        text,
        new Promise<null>((resolve, reject) => {
          timer = setTimeout(() => resolve(null), waitMs);
          abort = () => reject(signal!.reason);
          signal?.addEventListener("abort", abort, { once: true });
        }),
      ]);
      if (ready) return ready.state;
    } finally {
      clearTimeout(timer);
      if (abort) signal?.removeEventListener("abort", abort);
      // The job records and logs a failure that comes after the wait; the next request meets it.
      void text.catch(() => {});
    }
    const { errorCode: _settledBefore, ...state } = await this.snapshot(bookId);
    signal?.throwIfAborted();
    // The source may still be on its way from another device, before any extraction has started.
    return state.status === "ready" ? state : { ...state, status: "preparing" };
  }

  private preparationSourceConditions(source: TextSource, rebuild: boolean, busy: boolean): OperationCondition[] {
    if (rebuild && busy)
      return [{ kind: "capacity", state: "unavailable", reason: "text-rebuild-busy", errorCode: "library/text-busy" }];
    if (source.format === "virtual" && !source.available && !source.contentVersion)
      return [
        {
          kind: "provider",
          state: "unavailable",
          reason: "book-content-provider-unavailable",
          errorCode: "library/content-unavailable",
        },
      ];
    return [
      {
        kind: "object",
        state: source.contentVersion ? "satisfied" : "unknown",
        reason: source.contentVersion ? "source-version-known" : "source-content-not-loaded",
      },
      {
        kind: "provider",
        state: "unknown",
        reason: source.format === "virtual" ? "book-content-load-not-checked" : "text-extraction-not-checked",
      },
    ];
  }

  /** No parser/provider invocation or missing-file retrieval. */
  async preparationConditions(bookId: string, rebuild = false, signal?: AbortSignal): Promise<OperationCondition[]> {
    signal?.throwIfAborted();
    const source = await this.source(bookId);
    signal?.throwIfAborted();
    const job = this.jobs.get(bookId);
    const busy = !!job && job.version === source.contentVersion && job.sourceRevision === source.revision;
    const conditions = this.preparationSourceConditions(source, rebuild, busy);
    if (!source.contentVersion && source.format !== "virtual")
      conditions.push(
        ...((await this.deps.retrievalConditions?.(signal)) ?? [
          {
            kind: "provider" as const,
            state: "unknown" as const,
            reason: "source-retrieval-prerequisites-unavailable",
          },
        ]),
      );
    await this.checkSource(bookId, source.contentVersion, signal, source.revision);
    signal?.throwIfAborted();
    return conditions;
  }

  private notify(job: Job): void {
    for (const notify of job.consumers.values()) {
      try {
        notify.progress?.(structuredClone(job.snapshot));
      } catch (error) {
        this.deps.warn("Text preparation observer failed", error);
      }
    }
  }

  /** A cancelled request releases its lease, not another reader's work. */
  private join(bookId: string, job: Job, options: TextPreparationOptions): Promise<PreparedText> {
    const token = Symbol();
    job.cause = mergeEventCauses([job.cause, stampEventCause({}, options.origin)], {});
    job.consumers.set(token, options);
    return new Promise((resolve, reject) => {
      let finished = false;
      const release = () => {
        options.signal?.removeEventListener("abort", abort);
        job.consumers.delete(token);
        if (!job.settled && !job.consumers.size) {
          const cancelledBy = options.cancellationOrigin?.() ?? options.origin;
          job.cause = mergeEventCauses([job.cause, stampEventCause({}, cancelledBy)], {});
          job.controller.abort(new AppError("library/text-cancelled", "No text preparation consumers remain"));
          if (this.jobs.get(bookId) === job) {
            this.jobs.delete(bookId);
            this.changed(bookId, actorFromEvent(job.cause));
          }
        }
      };
      const abort = () => {
        if (finished) return;
        finished = true;
        release();
        const reason = options.signal?.reason ?? new AppError("library/text-cancelled", "Text request cancelled");
        if (options.drainOnCancel && !job.consumers.size)
          void job.promise.then(
            () => reject(reason),
            () => reject(reason),
          );
        else reject(reason);
      };
      options.signal?.addEventListener("abort", abort, { once: true });
      // Always attach to the shared promise, even if this caller already cancelled.
      void job.promise.then(
        (value) => {
          if (finished) return;
          finished = true;
          release();
          resolve(value);
        },
        (error) => {
          if (finished) return;
          finished = true;
          release();
          reject(error);
        },
      );
      if (options.signal?.aborted) abort();
      else {
        try {
          options.progress?.(structuredClone(job.snapshot));
          options.scheduling?.(job.waitReason);
        } catch (error) {
          this.deps.warn("Text preparation observer failed", error);
        }
      }
    });
  }

  private async request(bookId: string, waitForPdf: boolean, options: TextPreparationOptions): Promise<PreparedText> {
    options = { ...options, origin: causalActor(options.origin ?? "system") };
    options.signal?.throwIfAborted();
    assertOperationConditions(await this.preparationConditions(bookId, options.rebuild, options.signal));
    const source = await this.source(bookId, true);
    options.signal?.throwIfAborted();
    const version = source.contentVersion;
    if (!version) throw new AppError("library/content-unavailable", "Book source is unavailable");
    let job = this.jobs.get(bookId);
    if (job && (job.version !== version || job.sourceRevision !== source.revision)) {
      job.controller.abort(new AppError("reader/stale-location", "Text source changed"));
      job = undefined;
    }
    assertOperationConditions(this.preparationSourceConditions(source, options.rebuild === true, !!job));
    if (!job && !options.rebuild) {
      const prior = await this.run(bookId, version);
      await this.checkSource(bookId, version, undefined, source.revision);
      options.signal?.throwIfAborted();
      // Checked again: another request may have started a job while this one read.
      if (prior && textComplete(prior) && !this.jobs.has(bookId)) {
        this.failures.delete(bookId);
        return { index: await this.index(bookId, prior), state: snapshotFromRun(bookId, prior) };
      }
      // Only a live job of this source; a replaced one stays installed until it settles.
      const started = this.jobs.get(bookId);
      if (
        started &&
        !started.controller.signal.aborted &&
        started.version === version &&
        started.sourceRevision === source.revision
      )
        job = started;
    }
    if (!job) {
      // Install before asynchronous extraction, so callers share one parser.
      const controller = new AbortController();
      const preparing: BookTextSnapshot = {
        bookId,
        contentVersion: version,
        status: "preparing",
        text: "unknown",
        chapterCount: 0,
        progress: null,
      };
      const next: Job = {
        cause: stampEventCause({}, options.origin),
        version,
        sourceRevision: source.revision,
        controller,
        snapshot: preparing,
        settled: false,
        waitReason: null,
        consumers: new Map(),
        promise: Promise.resolve({ index: null, state: preparing }),
      };
      this.jobs.set(bookId, next);
      this.failures.delete(bookId);
      this.changed(bookId, actorFromEvent(next.cause));
      const signal = controller.signal;
      const live = () => {
        signal.throwIfAborted();
        if (this.jobs.get(bookId) !== next) throw new AppError("reader/stale-location", "Text extraction was replaced");
      };
      const current = async () => {
        live();
        await this.checkSource(bookId, version, signal, source.revision);
      };
      // Writes are serialized with removal and each is checked against the
      // source first. A change during one is found by the check of the next;
      // the last (`finalize`, which publishes the text) is checked after too.
      const guarded =
        <A extends unknown[], R>(write: (...args: A) => Promise<R>) =>
        (...args: A) =>
          this.queueWrite(bookId, async () => {
            await current();
            return write(...args);
          });
      const reads =
        <A extends unknown[], R>(read: (...args: A) => Promise<R>) =>
        async (...args: A) => {
          live();
          const result = await read(...args);
          live();
          return result;
        };
      const storage = this.storage;
      const store: ExtractionStore = {
        begin: guarded(async (input) => {
          const begun = await storage.begin(bookId, input);
          if (input.reset) options.onRebuildReset?.();
          return begun;
        }),
        putPieces: guarded((generation, pieces) => storage.putPieces(bookId, generation, pieces)),
        keepPieces: (generation, pieces) =>
          // Queued as the stop happens, so a resumed run's begin finds these sections;
          // the store refuses them once another generation replaced this one.
          this.queueWrite(bookId, async () => {
            await this.checkSource(bookId, version, undefined, source.revision);
            await storage.putPieces(bookId, generation, pieces);
          }),
        putOutcomes: guarded((generation, failures, unsupported) =>
          storage.putOutcomes(bookId, generation, failures, unsupported),
        ),
        pieceCuts: reads((generation, outlines) => storage.pieceCuts(bookId, generation, outlines)),
        readPiece: reads((generation, sectionIndex) => storage.readPiece(bookId, generation, sectionIndex)),
        resetChapters: guarded((generation) => storage.resetChapters(bookId, generation)),
        putChapters: guarded((generation, chapters) => storage.putChapters(bookId, generation, chapters)),
        finalize: guarded(async (generation, count, outline) => {
          const published = await storage.finalize(bookId, generation, count, outline);
          await current();
          return published;
        }),
      };
      next.promise = (async () => {
        await current();
        const result = await this.deps.content(bookId, version, signal, (book, chapters) =>
          extractBookText(book, {
            bookId,
            contentVersion: version,
            reset: options.rebuild === true,
            chapters,
            signal,
            store,
            readSection: (read) =>
              this.scheduler.read(
                signal,
                () =>
                  [...next.consumers.values()].some((consumer) => (consumer.priority?.() ?? "normal") === "normal")
                    ? "normal"
                    : "background",
                (reason) => {
                  if (next.waitReason === reason) return;
                  next.waitReason = reason;
                  for (const consumer of next.consumers.values()) {
                    try {
                      consumer.scheduling?.(reason);
                    } catch (error) {
                      this.deps.warn("Text scheduling observer failed", error);
                    }
                  }
                },
                read,
              ),
            pace: () => this.deps.yieldToReader(signal),
            progress: (snapshot) => {
              if (!signal.aborted) {
                next.snapshot = { ...snapshot, status: "preparing", chapterCount: 0 };
                this.notify(next);
              }
            },
            warn: this.deps.warn,
          }),
        );
        await current();
        if (!textComplete(result))
          throw new AppError(
            result.failures[0]?.code ??
              (result.unsupported.length || !result.required
                ? "library/text-unsupported"
                : "library/text-extraction-failed"),
            "Book text extraction did not read every required section",
            { retryable: result.failures.length > 0 },
          );
        return { index: await this.index(bookId, result), state: snapshotFromRun(bookId, result) };
      })()
        .catch((error) => {
          if (this.jobs.get(bookId) === next && !signal.aborted)
            this.failures.set(bookId, {
              version,
              sourceRevision: source.revision,
              code: errorCode(error) ?? "library/text-extraction-failed",
            });
          if (!signal.aborted) this.deps.warn("Book text extraction failed", error);
          throw error;
        })
        .finally(() => {
          next.settled = true;
          if (this.jobs.get(bookId) === next) {
            this.jobs.delete(bookId);
            this.changed(bookId, actorFromEvent(next.cause));
          }
        });
      job = next;
    }
    const pending = this.join(bookId, job, options);
    if (source.format === "pdf" && !waitForPdf) {
      // The job records/logs failures; this cold query deliberately does not wait.
      void pending.catch(() => {});
      return { index: null, state: structuredClone(job.snapshot) };
    }
    return pending;
  }

  async remove(bookId: string, origin: DomainActor = "system"): Promise<void> {
    const actor = causalActor(origin);
    this.jobs.get(bookId)?.controller.abort(new AppError("library/book-not-found", "Book was removed"));
    this.jobs.delete(bookId);
    this.failures.delete(bookId);
    this.changed(bookId, actor);
    await this.queueWrite(bookId, () => this.storage.remove(bookId));
    this.forget(bookId);
    this.changed(bookId, actor);
  }
}

export type { ChapterSource };
