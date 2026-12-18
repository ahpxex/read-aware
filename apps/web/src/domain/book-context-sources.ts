import {
  AppError,
  bookContextBoundaryAdmits,
  bookMemoryContextBundle,
  establishBookContextBoundary,
  normalizeBookContextSnapshot,
  normalizeReadingIntentScope,
  type BookContextBoundary,
  type BookContextSnapshot,
  type ContextBundle,
  type ReadingSessionSnapshot,
} from "@read-aware/core";
import { getBookContentState } from "./book-content-state";
import { getVirtualTextSource } from "../features/library/lib/virtual-text-source";
import { invoke } from "../platform/ipc";
import { needsSpoilerProtection } from "@read-aware/agent";
import { bookMemoryBoundary } from "./book-memory-boundary";
import { readingRuntime } from "./reading-runtime";

/** The chapters of a derived-text generation a snapshot captured, or what became of it. */
export type CapturedTextChapters =
  | { status: "replaced" }
  | { status: "incomplete" }
  | { status: "complete"; index: { contentVersion: string; chapters: readonly { hrefs: readonly string[] }[] } };
type CapturedText = (bookId: string, generation: string) => Promise<CapturedTextChapters>;

type Host = {
  read(bookId: string): Promise<unknown>;
  text: CapturedText;
  reader: Pick<typeof readingRuntime, "snapshot" | "observe">;
};

/**
 * Where a captured generation's chapters are read. The text store owns them
 * and registers its reader here: it sits above this layer, so the dependency
 * cannot run the other way.
 */
let capturedText: CapturedText | null = null;
export function provideCapturedText(read: CapturedText): void {
  capturedText = read;
}

/** Only verified persisted metadata, never a running extraction or raw book text item. */
async function chapterHrefs(source: BookContextSnapshot, host: Host, signal: AbortSignal): Promise<string[][] | null> {
  if (
    !needsSpoilerProtection({
      narrativity: source.flavor,
      spoilerSensitive: source.spoilerSensitive,
      status: source.readingStatus,
    }) ||
    source.format === "virtual" ||
    !source.contentHash ||
    !source.textHash
  )
    return null;
  // The captured hash names the published text generation; a rebuild since then is a conflict.
  const captured = await host.text(source.bookId, source.textHash);
  signal.throwIfAborted();
  if (captured.status === "replaced")
    throw new AppError("memory/conflict", "Derived text differs from the captured registry generation");
  // An incomplete or different-edition generation cannot establish a chapter fence.
  if (captured.status !== "complete" || captured.index.contentVersion !== `sha256:${source.contentHash}`) return null;
  return captured.index.chapters.map((chapter) => [...chapter.hrefs]);
}

/** One durable read of the book's own sources plus its verified chapter map. */
async function inspect(bookId: string, host: Host, signal: AbortSignal) {
  signal.throwIfAborted();
  const source = normalizeBookContextSnapshot(await host.read(bookId), bookId);
  signal.throwIfAborted();
  const chapters = await chapterHrefs(source, host, signal);
  signal.throwIfAborted();
  return { source, chapters };
}

/** The host-resolved fence for a captured reader state; an actor never supplies its own. */
function fence(source: BookContextSnapshot, chapters: string[][] | null, initial: ReadingSessionSnapshot) {
  const bookId = source.bookId;
  // A session-local location cannot be attached to another edition's chapter map.
  const sameSource =
    initial.bookId !== bookId ||
    initial.status !== "ready" ||
    initial.location?.contentVersion === `sha256:${source.contentHash}`;
  const mapped = sameSource ? (chapters?.map((hrefs, index) => ({ index, hrefs })) ?? null) : null;
  let boundary: BookContextBoundary = bookMemoryBoundary(
    {
      id: bookId,
      narrativity: source.flavor,
      spoilerSensitive: source.spoilerSensitive,
      readingStatus: source.readingStatus,
      progress: { href: source.href },
    },
    initial,
    mapped,
  );
  const href = initial.bookId === bookId ? initial.location?.href : source.href;
  if (boundary.kind === "before" && href && chapters) {
    const base = (value: string) => value.split("#")[0];
    const exact = chapters.filter((hrefs) => hrefs.includes(href));
    const matches = exact.length
      ? exact
      : chapters.filter((hrefs) => hrefs.some((candidate) => base(candidate) === base(href)));
    if (matches.length !== 1) boundary = { kind: "unknown" };
  }
  return { boundary, chapters: mapped?.map((chapter) => chapter.hrefs) ?? null };
}

function position(state: ReadingSessionSnapshot, bookId: string) {
  return JSON.stringify(
    state.bookId !== bookId
      ? null
      : [
          state.sessionId,
          state.status,
          state.sourceRevision ?? null,
          state.location?.contentVersion ?? null,
          state.location?.href ?? null,
          state.location?.cfi ?? null,
          state.location?.fraction ?? null,
        ],
  );
}

export function createBookContextSources(host: Host) {
  const observePosition = (bookId: string, onChange: (error: AppError) => void) => {
    const fingerprint = position(host.reader.snapshot(), bookId);
    return host.reader.observe((state) => {
      if (position(state, bookId) !== fingerprint)
        onChange(new AppError("memory/conflict", "Book context reading position changed"));
    });
  };
  return {
    open(bookId: string, caller?: AbortSignal) {
      normalizeReadingIntentScope({ kind: "book", id: bookId });
      const initial = host.reader.snapshot(),
        changed = new AbortController();
      const signal = AbortSignal.any([changed.signal, ...(caller ? [caller] : [])]);
      const dispose = observePosition(bookId, (error) => changed.abort(error));
      return {
        signal,
        dispose,
        read: async () => {
          const { source, chapters } = await inspect(bookId, host, signal);
          const current = fence(source, chapters, initial);
          const bundle = await bookMemoryContextBundle(source, current.boundary, current.chapters);
          signal.throwIfAborted();
          return bundle;
        },
      };
    },
    /** Text of a retained version is delivered only behind a fence the current reader state still admits. */
    async disclose(bundle: ContextBundle, caller?: AbortSignal): Promise<void> {
      const scope = bundle.content.scope;
      if (bundle.content.kind !== "book_memory_context" || scope.kind !== "book")
        throw new AppError("memory/invalid-query", "Not a book context bundle");
      const signal = caller ?? new AbortController().signal,
        initial = host.reader.snapshot();
      const { source, chapters } = await inspect(scope.id, host, signal);
      const current = fence(source, chapters, initial);
      // Without a current fence there is nothing to place; otherwise the retained fence must be recovered exactly.
      if (current.boundary.kind === "all") return;
      const retained = await establishBookContextBoundary(bundle, {
        bookId: scope.id,
        flavor: source.flavor,
        contentHash: source.contentHash,
        chapters: current.chapters,
      });
      signal.throwIfAborted();
      if (retained === null)
        throw new AppError("memory/forbidden", "Retained book context cannot be placed within the current edition");
      if (!bookContextBoundaryAdmits(current.boundary, retained))
        throw new AppError("memory/forbidden", "Retained book context exceeds the current reading boundary");
    },
    observePosition,
  };
}

export const bookContextSources = createBookContextSources({
  read: async (bookId) => {
    const before = await getBookContentState(bookId);
    // Unresolved virtual content supplies no current digest evidence. Do not fetch
    // private provider content just to export otherwise available memories/notes.
    const contentVersion =
      before.source === "virtual" ? (await getVirtualTextSource(bookId, false)).contentVersion : before.contentVersion;
    const result = await invoke("book_context_snapshot", { bookId, contentVersion });
    const after = await getBookContentState(bookId);
    if (before.sourceRevision !== after.sourceRevision)
      throw new AppError("memory/conflict", "Context source changed during read");
    return result;
  },
  text: (bookId, generation) => {
    if (!capturedText) throw new AppError("memory/unavailable", "Derived book text is not available");
    return capturedText(bookId, generation);
  },
  reader: readingRuntime,
});
