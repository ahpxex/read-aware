import { causalActor, type DomainActor } from "../platform/domain-actor";
import type { DomainActorOwners } from "./actor-owners";
import { AppError, FULL_DOMAIN_GRANTS, type DomainGrants } from "@read-aware/core";
import { createBookMemoryPort } from "../features/ai/agent/ports/book-memory-port";
import { createMemoryPort } from "../features/ai/agent/ports/memory-port";
import { createProfilePort } from "../features/ai/agent/ports/profile-port";
import { getBookRecord } from "../features/library/lib/library-db";
import { getPersistedBookTextIndex } from "../features/library/lib/book-text-store";
import { readingRuntime } from "./reading-runtime";
import { createMemoryQueries } from "./memory-queries";
import { bookMemoryBoundary } from "./book-memory-boundary";
import { inspectMemory, mutateMemory } from "./memory-management";
import { inspectBookClassification, changeBookClassification } from "./book-classification";
import { MemoryObserver } from "./memory-observer";
import { memoryObservationSources } from "./memory-observation-sources";
import { createLogger } from "../platform/logger";
import { createBookGraphTasks } from "./book-graph-tasks";
import { changeUserProfile } from "./user-profile";
import { completeOnboarding } from "./onboarding";
import { decideEntity, queryEntities } from "./entity-registry";
import { inspectProfileContext } from "./identity-consolidation";
import { contextBundleAccess } from "./context-bundle-access";
import type { ResourceOwner } from "../services/resource-owner";
import type { ResourceAccess } from "../services/resource-access";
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
  grants: DomainGrants = FULL_DOMAIN_GRANTS,
  owners: DomainActorOwners = {},
) {
  const entitySignal = (signal?: AbortSignal) =>
    lifetime && signal ? AbortSignal.any([lifetime, signal]) : (lifetime ?? signal);
  const context = contextBundleAccess({ origin, grants, lifetime });
  const memory = createMemoryPort(),
    bookMemory = createBookMemoryPort();
  const profile = (query?: import("@read-aware/core").UserProfileQuery) =>
    createProfilePort().readProfile(query, lifetime);
  const profileContext = (query?: import("@read-aware/core").ProfileInspectionQuery, signal?: AbortSignal) =>
    inspectProfileContext(query, entitySignal(signal));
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
    if (query.kind === "profileContext") return { kind: query.kind, page: await profileContext(query.query) };
    if (query.kind === "search") return { kind: query.kind, memories: await queries.search(query.query) };
    if (query.kind === "page") return { kind: query.kind, page: await queries.page(query.query) };
    if (query.kind === "inspect") return { kind: query.kind, snapshot: await inspectMemory(query.memoryId, lifetime) };
    if (query.kind === "classification")
      return { kind: query.kind, snapshot: await inspectBookClassification(query.bookId, lifetime) };
    if (query.kind === "graphTasks") return { kind: query.kind, tasks: await tasks.list(query.bookId) };
    if (query.kind === "graphTask") return { kind: query.kind, task: await tasks.get(query.bookId, query.taskId) };
    return { kind: query.kind, graph: await queries.bookGraph(query.bookId, query.query) };
  };
  return {
    queries: {
      ...queries,
      profile,
      profileContext,
      entities: (query?: import("@read-aware/core").EntityQuery, signal?: AbortSignal) =>
        queryEntities(query, entitySignal(signal)),
      inspect: (id: string, signal?: AbortSignal) => inspectMemory(id, entitySignal(signal)),
      classification: (bookId: string, signal?: AbortSignal) => inspectBookClassification(bookId, entitySignal(signal)),
      listGraphTasks: (bookId: string) => tasks.list(bookId),
      getGraphTask: (bookId: string, taskId: string) => tasks.get(bookId, taskId),
      context: {
        history: (query: import("@read-aware/core").ContextBundleHistoryQuery, signal?: AbortSignal) =>
          context.history(query, signal),
        read: (query: import("@read-aware/core").ContextBundleReadQuery, signal?: AbortSignal) =>
          context.read(query, signal),
        export: (
          query: import("@read-aware/core").ContextBundleReadQuery,
          owner: ResourceOwner,
          signal?: AbortSignal,
          access?: ResourceAccess,
        ) => context.export(query, owner, signal, access),
      },
    },
    commands: {
      mutate: (input: import("@read-aware/core").MemoryMutation, signal?: AbortSignal) => {
        const work = mutateMemory(input, origin, entitySignal(signal));
        trackCleanup?.(settled(work));
        return work;
      },
      context: {
        capture: (selector: import("@read-aware/core").ContextBundleSelector, signal?: AbortSignal) => {
          const work = context.capture(selector, signal);
          // Publication dispatched to native drains to its real receipt even when the caller retires.
          trackCleanup?.(settled(work));
          return work;
        },
      },
      updateProfile: (input: import("@read-aware/core").UserProfileChange) => {
        const work = changeUserProfile(input, origin, lifetime);
        trackCleanup?.(settled(work));
        return work;
      },
      completeOnboarding: (input: import("@read-aware/core").OnboardingChange, signal?: AbortSignal) => {
        const work = completeOnboarding(input, origin, entitySignal(signal));
        trackCleanup?.(settled(work));
        return work;
      },
      decideEntity: (input: import("@read-aware/core").EntityDecision, signal?: AbortSignal) => {
        const work = decideEntity(input, origin, entitySignal(signal));
        // The caller owns write errors; retirement still waits for the native transaction.
        trackCleanup?.(settled(work));
        return work;
      },
      classify: (input: import("@read-aware/core").BookClassificationChange, signal?: AbortSignal) => {
        const work = changeBookClassification(input, origin, entitySignal(signal));
        trackCleanup?.(settled(work));
        return work;
      },
      startGraphTask: (
        bookId: string,
        mode: "catch-up" | "rebuild",
        options?: import("@read-aware/core").BookGraphTaskOptions,
        access?: ResourceAccess,
      ) =>
        retainGraphTaskAccess(
          tasks.start(bookId, mode, options, entitySignal(access?.signal), causalActor(origin)),
          access,
        ),
      cancelGraphTask: (bookId: string, taskId: string) => tasks.cancel(bookId, taskId, causalActor(origin)),
      retryGraphTask: (
        bookId: string,
        taskId: string,
        options?: import("@read-aware/core").BookGraphTaskOptions,
        access?: ResourceAccess,
      ) =>
        retainGraphTaskAccess(
          tasks.retry(bookId, taskId, options, entitySignal(access?.signal), causalActor(origin)),
          access,
        ),
    },
    events: {
      observe: (
        input: MemoryObservationQuery,
        handler: (event: MemoryObservation) => unknown,
        authorizedRead?: (query: MemoryObservationQuery) => Promise<MemoryObservationResult>,
      ) =>
        observer.observe(input, authorizedRead ?? read, handler, lifetime, (query) =>
          memoryObservationSources(query, origin, tasks),
        ),
    },
  };

  async function retainGraphTaskAccess(
    work: Promise<import("@read-aware/core").BookGraphTaskSnapshot>,
    access?: ResourceAccess,
  ) {
    try {
      const task = await work;
      if (access)
        void tasks.whenSettled(task.bookId, task.taskId).then(
          () => access.dispose(),
          () => access.dispose(),
        );
      return task;
    } catch (error) {
      access?.dispose();
      throw error;
    }
  }
}
