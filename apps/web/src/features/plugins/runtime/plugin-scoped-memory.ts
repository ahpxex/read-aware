import {
  AppError,
  normalizeBookGraphTaskOptions,
  normalizeMemoryMutation,
  normalizeMemoryPageQuery,
  normalizeMemoryQuery,
  validateMemoryId,
  type MemoryObservationQuery,
  type MemoryObservationResult,
  type BookGraphTaskOptions,
  type MemoryRecord,
  type MemorySnapshot,
} from "@read-aware/core";
import { normalizeBookGraphQuery } from "@read-aware/agent";
import type { PluginCallOptions, PluginContext } from "@read-aware/plugin-types";
import type { ActorDomainView } from "@/domain/registry";
import { normalizeMemoryObservation } from "@/domain/memory-observer";
import {
  pluginObjectAccessDenied,
  runFenced,
  type PluginBookAccessPolicy,
  type PluginBookAccessFence,
} from "@/domain/plugin-object-access";
import type { ResourceAccess } from "@/services/resource-access";
import { pluginOperationSignal } from "./plugin-call-options";
import type { PluginLifecycleController } from "./plugin-lifecycle";
import { restricted, restrictSurface, type RestrictedPolicy } from "./plugin-restricted-surface";

type PluginMemory = NonNullable<PluginContext["domains"]["memory"]>;

/** A memory as plugins get it: with the token a conditional change names. */
export const memoryWithRevision = (snapshot: MemorySnapshot | null) =>
  snapshot && { ...snapshot.memory, revision: snapshot.revision };

export function graphRequest(input: unknown): { mode: "catch-up" | "rebuild"; options: BookGraphTaskOptions } {
  if (input !== undefined && (!input || typeof input !== "object" || Array.isArray(input)))
    throw new AppError("memory/invalid-input", "Invalid graph request");
  const { rebuild, ...options } = (input ?? {}) as { rebuild?: unknown };
  if (rebuild !== undefined && typeof rebuild !== "boolean")
    throw new AppError("memory/invalid-input", "`rebuild` must be true or false");
  return {
    mode: rebuild ? "rebuild" : "catch-up",
    options: normalizeBookGraphTaskOptions(Object.keys(options).length ? options : undefined),
  };
}

/** Restrict the shared semantic memory API, including its asynchronous consumers.
 * Global profile/identity operations require an all-books grant; a book grant
 * never silently broadens a query or redacts an immutable context version. */
export function scopePluginMemory(
  memory: NonNullable<ActorDomainView["memory"]>,
  policy: PluginBookAccessPolicy,
  lifecycle: PluginLifecycleController,
  canGenerate: boolean,
): PluginMemory {
  const denied = (operation: string): never => {
    throw pluginObjectAccessDenied(`memory.${operation}`);
  };
  const scopeBook = (scopes: readonly string[]) => {
    if (scopes.length !== 1 || !scopes[0]?.startsWith("book:")) return denied("scopes");
    const bookId = scopes[0].slice(5);
    policy.assertBook(bookId, "memory.scopes");
    return bookId;
  };
  const checkRecord = (record: MemoryRecord) => {
    scopeBook([record.scope]);
  };
  const begin = (operation: string, bookId?: string) =>
    bookId !== undefined
      ? policy.beginBook(bookId, `memory.${operation}`)
      : policy.grant.mode === "book"
        ? policy.beginBook(policy.grant.bookId, `memory.${operation}`)
        : policy.beginCurrent(`memory.${operation}`);

  async function run<T>(
    operation: string,
    bookId: string | undefined,
    work: (access: ResourceAccess) => Promise<T>,
    options?: PluginCallOptions,
    mode: "read" | "write" = "read",
  ): Promise<T> {
    lifecycle.assertActive(`memory.${operation}`);
    const caller = pluginOperationSignal(lifecycle.signal, options);
    return runFenced(
      begin(operation, bookId),
      (access) =>
        mode === "read" ? lifecycle.read(`memory.${operation}`, () => work(access), access.signal) : work(access),
      { signals: [caller] },
    );
  }

  const inspect = (id: string) => {
    validateMemoryId(id);
    return run("get", undefined, async (access) => {
      const snapshot = await memory.queries.inspect(id, access.signal);
      access.signal.throwIfAborted();
      if (snapshot) checkRecord(snapshot.memory);
      return snapshot;
    });
  };
  const queryPolicy: RestrictedPolicy<PluginMemory["queries"]> = {
    profile: restricted.deny,
    search: restricted.read((input) => {
      const query = normalizeMemoryQuery(input),
        bookId = scopeBook(query.scopes);
      return run("search", bookId, async (access) => {
        const rows = await memory.queries.search(query);
        access.signal.throwIfAborted();
        rows.forEach(checkRecord);
        return rows;
      });
    }),
    page: restricted.read((input) => {
      const query = normalizeMemoryPageQuery(input),
        bookId = scopeBook(query.scopes);
      return run("page", bookId, async (access) => {
        const page = await memory.queries.page(query);
        access.signal.throwIfAborted();
        page.items.forEach(checkRecord);
        return page;
      });
    }),
    get: restricted.read(async (id) => memoryWithRevision(await inspect(id))),
    bookGraph: restricted.read((bookId, input) => {
      const query = normalizeBookGraphQuery(input ?? {});
      return run("bookGraph", bookId, () => memory.queries.bookGraph(bookId, query));
    }),
  };
  // Observation polls go through the built surface, so they share its lifecycle rules.
  const readObservation = async (query: MemoryObservationQuery): Promise<MemoryObservationResult> => {
    const queries = surface.queries;
    switch (query.kind) {
      case "profile":
        return denied(query.kind);
      case "search":
        return { kind: query.kind, memories: await queries.search(query.query) };
      case "page":
        return { kind: query.kind, page: await queries.page(query.query) };
      case "inspect":
        return { kind: query.kind, snapshot: await inspect(query.memoryId) };
      case "bookGraph":
        return { kind: query.kind, graph: await queries.bookGraph(query.bookId, query.query) };
    }
  };
  const commandPolicy = (
    commands: NonNullable<typeof memory.commands>,
  ): RestrictedPolicy<NonNullable<PluginMemory["commands"]>> => ({
    mutate: restricted.command((input) => {
      const change = normalizeMemoryMutation(input);
      return run(
        "mutate",
        undefined,
        async (access) => {
          // Scope is immutable. Native CAS pins the authorized row through dispatch.
          const snapshot = await memory.queries.inspect(change.memoryId, access.signal);
          if (!snapshot) throw new AppError("memory/conflict", "Memory no longer exists");
          checkRecord(snapshot.memory);
          if (snapshot.revision !== change.expectedRevision)
            throw new AppError("memory/conflict", "Memory changed before submission");
          access.signal.throwIfAborted();
          return commands.mutate(change, access.signal);
        },
        undefined,
        "write",
      );
    }),
    buildGraph: restricted.command((bookId, input, call) => {
      if (!canGenerate) throw new AppError("memory/forbidden", "Graph generation requires service:llm");
      const { mode, options } = graphRequest(input);
      return run(
        "buildGraph",
        bookId,
        (access) => commands.buildGraph(bookId, mode, options, access.signal),
        call,
        "write",
      );
    }),
  });
  const surface: PluginMemory = restrictSurface<PluginMemory>(lifecycle, "domains.memory", {
    queries: queryPolicy,
    events: {
      observe: restricted.observe((input, handler) => {
        const query = normalizeMemoryObservation(input);
        if (query.kind === "profile") denied(query.kind);
        if (typeof handler !== "function")
          throw new AppError("memory/invalid-query", "Expected an observation callback");
        return () => {
          let pending: PluginBookAccessFence | undefined,
            disposed = false;
          const stop = memory.events.observe(
            query,
            async (event) => {
              try {
                if (event.status === "ready") {
                  await pending?.assertUnchanged({ retain: true });
                  pending?.signal?.throwIfAborted();
                }
                if (!disposed) return await handler(event);
              } finally {
                pending?.dispose();
                pending = undefined;
              }
            },
            async (input) => {
              // Keep the poll's authority until delivery, closing the microtask gap
              // between a successful read and an asynchronous Worker callback.
              const bookId =
                input.kind === "search" || input.kind === "page"
                  ? scopeBook(input.query.scopes)
                  : "bookId" in input
                    ? input.bookId
                    : undefined;
              pending?.dispose();
              pending = await begin("observe", bookId);
              if (disposed) {
                pending.dispose();
                throw new AppError("memory/cancelled", "Memory observer retired");
              }
              try {
                return await readObservation(input);
              } catch (error) {
                pending?.dispose();
                pending = undefined;
                throw error;
              }
            },
          );
          return {
            dispose: () => {
              disposed = true;
              stop();
              pending?.dispose();
              pending = undefined;
            },
          };
        };
      }),
    },
    commands: memory.commands ? commandPolicy(memory.commands) : restricted.absent,
  });
  return surface;
}
