import { causalActor, type DomainActor } from "../platform/domain-actor";
import type { DomainActorOwners } from "./actor-owners";
import { AppError } from "@read-aware/core";
import { createBookMemoryPort } from "../features/ai/agent/ports/book-memory-port";
import { createMemoryPort } from "../features/ai/agent/ports/memory-port";
import { createProfilePort } from "../features/ai/agent/ports/profile-port";
import { getBookRecord } from "../features/library/lib/library-db";
import { getPersistedBookTextIndex } from "../features/library/lib/book-text-store";
import { readingRuntime } from "./reading-runtime";
import { createMemoryQueries } from "./memory-queries";
import { bookMemoryBoundary } from "./book-memory-boundary";
import { inspectMemory, mutateMemory } from "./memory-management";
import { MemoryObserver } from "./memory-observer";
import { memoryObservationSources } from "./memory-observation-sources";
import { createLogger } from "../platform/logger";
import { createBookGraphTasks } from "./book-graph-tasks";
import type { MemoryObservation, MemoryObservationQuery, MemoryObservationResult } from "@read-aware/core";
import { settled } from "../platform/write-settlement";

const log = createLogger("memory-observation");
const observer = new MemoryObserver({
  schedule: (work) => {
    const timer = setTimeout(work, 1000);
    return () => clearTimeout(timer);
  },
  report: (error) => log.warn("Memory observation failed", error),
});

/** Memory reads do not import books, construct digests, or grant raw projection writes.
 * Context bundles also check the recipe's other source domains against the actor's grants. */
export function createMemoryDomain(
  origin: DomainActor,
  lifetime?: AbortSignal,
  trackCleanup?: (work: Promise<void>) => void,
  owners: DomainActorOwners = {},
) {
  const entitySignal = (signal?: AbortSignal) =>
    lifetime && signal ? AbortSignal.any([lifetime, signal]) : (lifetime ?? signal);
  const memory = createMemoryPort(),
    bookMemory = createBookMemoryPort();
  const profile = (query?: import("@read-aware/core").UserProfileQuery) =>
    createProfilePort().readProfile(query, lifetime);
  const tasks = (owners.graphTasks ??= createBookGraphTasks(lifetime, trackCleanup));
  const queries = createMemoryQueries(
    {
      search: memory.searchMemories,
      page: memory.pageMemories,
      graph: async (bookId) => {
        const digests = await bookMemory.listDigests(bookId);
        const chapters = (await getPersistedBookTextIndex(bookId))?.chapters;
        const book = await getBookRecord(bookId);
        if (!book) throw new AppError("reader/book-not-found", "Book not found");
        const boundary = bookMemoryBoundary(
          book,
          readingRuntime.snapshot(),
          chapters?.map((chapter) => ({ index: chapter.index, hrefs: chapter.hrefs })) ?? null,
        );
        return { digests, boundary, flavor: book.narrativity ?? undefined };
      },
    },
    lifetime,
  );
  const read = async (query: MemoryObservationQuery): Promise<MemoryObservationResult> => {
    if (query.kind === "profile") return { kind: query.kind, profile: await profile(query.query) };
    if (query.kind === "search") return { kind: query.kind, memories: await queries.search(query.query) };
    if (query.kind === "page") return { kind: query.kind, page: await queries.page(query.query) };
    if (query.kind === "inspect") return { kind: query.kind, snapshot: await inspectMemory(query.memoryId, lifetime) };
    return { kind: query.kind, graph: await queries.bookGraph(query.bookId, query.query) };
  };
  return {
    queries: {
      ...queries,
      profile,
      inspect: (id: string, signal?: AbortSignal) => inspectMemory(id, entitySignal(signal)),
    },
    commands: {
      mutate: (input: import("@read-aware/core").MemoryMutation, signal?: AbortSignal) => {
        const work = mutateMemory(input, origin, entitySignal(signal));
        trackCleanup?.(settled(work));
        return work;
      },
      /** Work out the people and relations of a book's chapters; answers when the pass has ended. */
      buildGraph: (
        bookId: string,
        mode: "catch-up" | "rebuild",
        options?: import("@read-aware/core").BookGraphTaskOptions,
        signal?: AbortSignal,
      ) => tasks.build(bookId, mode, options, entitySignal(signal), causalActor(origin)),
    },
    events: {
      observe: (
        input: MemoryObservationQuery,
        handler: (event: MemoryObservation) => unknown,
        authorizedRead?: (query: MemoryObservationQuery) => Promise<MemoryObservationResult>,
      ) =>
        observer.observe(input, authorizedRead ?? read, handler, lifetime, (query) =>
          memoryObservationSources(query, origin),
        ),
    },
  };
}
