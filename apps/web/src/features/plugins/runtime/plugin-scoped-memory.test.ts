import { expect, test } from "bun:test";
import type { DigestReport } from "@read-aware/agent";
import { AppError, type MemoryRecord, type MemorySnapshot, type MemoryObservation } from "@read-aware/core";
import type { PluginBookAccess } from "@read-aware/plugin-types";
import { createMemoryDomain } from "@/domain/memory";
import { createPluginBookAccessPolicy, type CurrentBookSnapshot } from "@/domain/plugin-object-access";
import { PluginLifecycleController } from "./plugin-lifecycle";
import { scopePluginMemory } from "./plugin-scoped-memory";
import { deferred } from "@tests/helpers/entity-host";

const revision = `mem1:${"a".repeat(64)}`;
const row = (scope: MemoryRecord["scope"] = "book:a"): MemoryRecord => ({
  id: "m",
  scope,
  kind: "fact",
  content: "book fact",
  importance: 1,
  evidenceCount: 1,
  createdAt: "t",
  updatedAt: "t",
});
function fixture(grant: PluginBookAccess = { mode: "current" }, llm = true) {
  let current: CurrentBookSnapshot = { bookId: "a", sessionId: "a1" };
  const listeners = new Set<(value: CurrentBookSnapshot) => unknown>();
  const policy = createPluginBookAccessPolicy(
    grant,
    async () => current,
    (handler) => {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },
    () => current,
  );
  const lifecycle = new PluginLifecycleController([]);
  lifecycle.promote();
  const raw = createMemoryDomain("plugin:scoped-memory", lifecycle.signal, (work) => lifecycle.trackCleanup(work));
  const api = scopePluginMemory(raw, policy, lifecycle, llm);
  return {
    raw,
    api,
    lifecycle,
    listeners,
    switchBook: (bookId: string | null, sessionId = `${bookId}1`) => {
      current = { bookId, sessionId };
      for (const handler of [...listeners]) handler(current);
    },
    close: async () => {
      lifecycle.stop();
      await lifecycle.drainCleanups();
    },
  };
}

test("fixed-book memory queries work without that book open, freeze input, and refuse global or mixed scopes", async () => {
  const f = fixture({ mode: "book", bookId: "a" });
  f.switchBook("b");
  let readScopes: unknown,
    calls = 0;
  f.raw.queries.page = async (query) => {
    readScopes = query.scopes;
    calls++;
    return { items: [row()], total: 1, offset: 0, nextOffset: null, revision: "page" };
  };
  f.raw.queries.inspect = async (id) => ({ memory: row(id === "mine" ? "book:a" : "book:b"), revision });
  try {
    const query = { scopes: ["book:a" as const] };
    const work = f.api.queries.page(query);
    query.scopes[0] = "book:b" as "book:a";
    expect((await work).items[0]?.scope).toBe("book:a");
    expect(readScopes).toEqual(["book:a"]);
    for (const scopes of [["user"], ["global"], ["book:b"], ["book:a", "book:b"]] as MemoryRecord["scope"][][]) {
      expect(() => f.api.queries.page({ scopes })).toThrow(
        expect.objectContaining({ code: "plugin/object-access-denied" }),
      );
    }
    expect(calls).toBe(1);
    await expect(f.api.queries.get("m")).rejects.toMatchObject({ code: "plugin/object-access-denied" });
    expect(await f.api.queries.get("mine")).toEqual({ ...row(), revision });
    expect(() => f.api.queries.profile()).toThrow(expect.objectContaining({ code: "plugin/object-access-denied" }));
    f.raw.queries.page = async () => ({
      items: [row("user")],
      total: 1,
      offset: 0,
      nextOffset: null,
      revision: "page",
    });
    await expect(f.api.queries.page({ scopes: ["book:a"] })).rejects.toMatchObject({
      code: "plugin/object-access-denied",
    });
  } finally {
    await f.close();
  }
});

test("a current-book query rejects promptly after a switch and drains its actual read", async () => {
  const f = fixture(),
    entered = deferred(),
    gate = deferred();
  f.raw.queries.search = async () => {
    entered.resolve();
    await gate.promise;
    return [row()];
  };
  try {
    const pending = f.api.queries.search({ scopes: ["book:a"] });
    await entered.promise;
    f.switchBook("b");
    await expect(pending).rejects.toMatchObject({ code: "plugin/object-access-denied" });
    expect(f.listeners.size).toBe(0);
    gate.resolve();
    await f.lifecycle.drainCleanups();
  } finally {
    gate.resolve();
    await f.close();
  }
});

test("conditional mutations authorize the inspected immutable scope and preserve CAS and pre-dispatch cancellation", async () => {
  const f = fixture();
  let snapshot: MemorySnapshot = { memory: row(), revision },
    writes = 0;
  f.raw.queries.inspect = async () => snapshot;
  f.raw.commands.mutate = async (input, signal) => {
    signal?.throwIfAborted();
    writes++;
    return { memoryId: input.memoryId, revision: null };
  };
  const change = { op: "forget" as const, memoryId: "m", expectedRevision: revision };
  try {
    expect((await f.api.commands!.mutate(change)).memoryId).toBe("m");
    expect(writes).toBe(1);
    snapshot = { memory: row("book:b"), revision };
    await expect(f.api.commands!.mutate(change)).rejects.toMatchObject({ code: "plugin/object-access-denied" });
    snapshot = { memory: row(), revision: `mem1:${"b".repeat(64)}` };
    await expect(f.api.commands!.mutate(change)).rejects.toMatchObject({ code: "memory/conflict" });
    f.raw.queries.inspect = async () => {
      f.switchBook("b");
      return { memory: row(), revision };
    };
    await expect(f.api.commands!.mutate(change)).rejects.toMatchObject({ code: "plugin/object-access-denied" });
    expect(writes).toBe(1);
  } finally {
    await f.close();
  }
});

test("building a book's graph answers with what it did, and stops when the reader leaves the book", async () => {
  const f = fixture(),
    gate = deferred(),
    entered = deferred();
  const report = { status: "complete", eligible: 1, attempted: 1, digested: 1, remaining: 0 } as DigestReport;
  const calls: unknown[] = [];
  let signal: AbortSignal | undefined;
  f.raw.commands.buildGraph = async (bookId, mode, options, inputSignal) => {
    calls.push([bookId, mode, options]);
    signal = inputSignal;
    if (calls.length === 1) return report;
    entered.resolve();
    await gate.promise;
    return report;
  };
  try {
    expect(await f.api.commands!.buildGraph("a", { rebuild: true, maxChapters: 1 })).toBe(report);
    expect(calls).toEqual([["a", "rebuild", { maxChapters: 1 }]]);
    expect(() => f.api.commands!.buildGraph("b")).toThrow(
      expect.objectContaining({ code: "plugin/object-access-denied" }),
    );
    for (const input of [null, [], { rebuild: 1 }, { maxChapters: 0 }, { mode: "rebuild" }])
      expect(() => f.api.commands!.buildGraph("a", input as never)).toThrow(AppError);
    const pending = f.api.commands!.buildGraph("a");
    await entered.promise;
    expect(signal?.aborted).toBe(false);
    f.switchBook("a", "a2");
    expect(signal?.aborted).toBe(true);
    gate.resolve();
    await expect(pending).rejects.toMatchObject({ code: "plugin/object-access-denied" });
    expect(f.listeners.size).toBe(0);
    expect(calls).toHaveLength(2);
  } finally {
    gate.resolve();
    await f.close();
  }
});

test("building a graph spends the reader's model, so it needs that permission too", async () => {
  const f = fixture({ mode: "book", bookId: "a" }, false);
  f.raw.commands.buildGraph = async () => {
    throw Error("Unexpected graph");
  };
  try {
    expect(() => f.api.commands!.buildGraph("a")).toThrow(expect.objectContaining({ code: "memory/forbidden" }));
  } finally {
    await f.close();
  }
});

test("memory observation rejects a book switch between its successful read and callback delivery", async () => {
  const f = fixture(),
    delivered: MemoryObservation[] = [];
  f.raw.queries.search = async () => [row()];
  let callback: ((event: MemoryObservation) => unknown) | undefined;
  let read:
    | ((
        input: import("@read-aware/core").MemoryObservationQuery,
      ) => Promise<import("@read-aware/core").MemoryObservationResult>)
    | undefined;
  f.raw.events.observe = (_query, handler, authorizedRead) => {
    callback = handler;
    read = authorizedRead;
    return () => {};
  };
  const query = { kind: "search" as const, query: { scopes: ["book:a" as const] } };
  const subscription = f.api.events.observe(query, (event) => {
    delivered.push(event);
  });
  try {
    const result = await read!(query);
    f.switchBook("b");
    await expect(Promise.resolve(callback!({ status: "ready", revision: 1, result }))).rejects.toMatchObject({
      code: "plugin/object-access-denied",
    });
    expect(delivered).toEqual([]);
    expect(f.listeners.size).toBe(0);
    await expect(read!(query)).rejects.toMatchObject({ code: "plugin/object-access-denied" });
  } finally {
    subscription.dispose();
    await f.close();
  }
});
