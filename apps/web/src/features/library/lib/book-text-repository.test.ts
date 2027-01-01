import { expect, test } from "bun:test";
import { AppError } from "@read-aware/core";
import type { FoliateBook } from "@/features/reader/lib/foliate-engine";
import { BookTextRepository, type BookTextIndex, type TextSource } from "./book-text-repository";
import { createMemoryBookTextStorage, type BookTextStorage } from "./book-text-storage";
import { actorCause, causalActor, reactionActor, type DomainActor } from "@/platform/domain-actor";
import { buildChapterMap } from "@foliate/chapter-map";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
const prose = "A complete chapter with enough text for the existing chapter indexing policy.";
const makeBook = (readers: (() => Promise<string>)[]) =>
  ({ sections: readers.map((getText, i) => ({ id: `s${i}`, getText })) }) as FoliateBook;
const WRITES = ["begin", "putPieces", "putOutcomes", "resetChapters", "putChapters", "finalize"] as const;
type WriteName = (typeof WRITES)[number];
type Stored = NonNullable<ReturnType<ReturnType<typeof createMemoryBookTextStorage>["books"]["get"]>>;
/** What a stored text holds, as one string. */
const serialized = (stored: Stored | null) =>
  JSON.stringify({
    run: stored?.run,
    pieces: [...(stored?.pieces.values() ?? [])],
    chapters: [...(stored?.chapters.values() ?? [])],
  });
/** The chapters of an index, or none. */
const listed = (index: BookTextIndex | null | undefined) => index?.chapters ?? [];

/**
 * The in-memory store behind a repository, with writes that can be held or
 * failed and chapter-list reads counted.
 */
function memoryStore() {
  const memory = createMemoryBookTextStorage();
  let beforeWrite = async (_name: WriteName) => {};
  let writeError: unknown;
  let listReads = 0;
  const storage: BookTextStorage = {
    state: (bookId) => memory.state(bookId),
    begin: (...args) => memory.begin(...args),
    putPieces: (...args) => memory.putPieces(...args),
    putOutcomes: (...args) => memory.putOutcomes(...args),
    pieceCuts: (...args) => memory.pieceCuts(...args),
    readPiece: (...args) => memory.readPiece(...args),
    resetChapters: (...args) => memory.resetChapters(...args),
    putChapters: (...args) => memory.putChapters(...args),
    finalize: (...args) => memory.finalize(...args),
    chapters: (...args) => {
      listReads++;
      return memory.chapters(...args);
    },
    readChapter: (...args) => memory.readChapter(...args),
    outline: (...args) => memory.outline(...args),
    search: (...args) => memory.search(...args),
    searchShelf: (...args) => memory.searchShelf(...args),
    foldLocales: (...args) => memory.foldLocales(...args),
    searchCandidates: (...args) => memory.searchCandidates(...args),
    remove: (bookId) => memory.remove(bookId),
  };
  for (const name of WRITES) {
    const write = storage[name] as (...args: unknown[]) => Promise<unknown>;
    (storage as unknown as Record<string, unknown>)[name] = async (...args: unknown[]) => {
      await beforeWrite(name);
      if (writeError) throw writeError;
      return write(...args);
    };
  }
  return {
    storage,
    memory,
    listReads: () => listReads,
    /** The stored text of "book", or null. */
    saved: (): Stored | null => memory.books.get("book") ?? null,
    seed: (value: Stored | null) => {
      if (value) memory.books.set("book", structuredClone(value));
      else memory.books.delete("book");
    },
    beforeWrite: (value: (name: WriteName) => Promise<void>) => {
      beforeWrite = value;
    },
    writeError: (value?: unknown) => {
      writeError = value;
    },
  };
}

function harness(book = makeBook([async () => prose])) {
  let source: TextSource = { format: "fb2", contentVersion: "sha256:a" };
  let exists = true,
    parses = 0;
  let sourceError: unknown;
  const store = memoryStore();
  const warnings: unknown[] = [],
    sourceReads: boolean[] = [],
    signals: AbortSignal[] = [],
    changes: DomainActor[] = [];
  const repo = new BookTextRepository({
    source: async (_id, fetch) => {
      sourceReads.push(fetch);
      if (sourceError) throw sourceError;
      if (!exists) throw new AppError("library/book-not-found", "gone");
      return { ...source };
    },
    storage: store.storage,
    content: async (_id, _version, signal, read) => {
      parses++;
      signals.push(signal);
      return read(book, await buildChapterMap(book));
    },
    yieldToReader: async () => {},
    warn: (_message, error) => {
      warnings.push(error);
    },
    changed: (_bookId, actor) => {
      changes.push(actor);
    },
  });
  /** A chapter's text, extracting first when needed. */
  const chapterText = async (index = 0) => (await repo.readChapter("book", index, { text: true, layout: false }))?.text;
  /** The text of a published chapter, read without starting an extraction. */
  const publishedText = async (index = 0) => {
    const published = await repo.persisted("book");
    if (!published) return undefined;
    return (await store.storage.readChapter("book", published.generation, index, { text: true, layout: false }))?.text;
  };
  return {
    repo,
    warnings,
    sourceReads,
    signals,
    changes,
    saved: store.saved,
    seed: store.seed,
    listReads: store.listReads,
    beforeWrite: store.beforeWrite,
    writeError: store.writeError,
    publishedText,
    chapterText,
    parses: () => parses,
    source: (value: TextSource) => {
      source = value;
    },
    book: (value: FoliateBook) => {
      book = value;
    },
    exists: (value: boolean) => {
      exists = value;
    },
    sourceError: (value?: unknown) => {
      sourceError = value;
    },
  };
}

test("shared text completion preserves both steps of one causal path outside persisted text", async () => {
  const entered = deferred(),
    gate = deferred<string>(),
    joined = deferred();
  const h = harness(
    makeBook([
      async () => {
        entered.resolve();
        return gate.promise;
      },
    ]),
  );
  const root = causalActor("user"),
    first = reactionActor("plugin:a", "a", actorCause(root)!);
  const second = reactionActor("plugin:b", "b", actorCause(first)!);
  const a = h.repo.prepare("book", { origin: first });
  await entered.promise;
  const b = h.repo.prepare("book", { origin: second, progress: () => joined.resolve() });
  await joined.promise;
  expect(await h.repo.persisted("book")).toBeNull();
  gate.resolve(prose);
  await Promise.all([a, b]);
  const cause = actorCause(h.changes.at(-1)!)!;
  expect(cause.root).toBe(actorCause(root)!.root);
  for (const rule of ["a", "b"])
    expect(() => reactionActor("plugin:again", rule, cause)).toThrow(
      expect.objectContaining({ code: "plugin/event-cycle" }),
    );
  expect(serialized(h.saved())).not.toContain(cause.root);
  expect(listed(await h.repo.persisted("book"))).toHaveLength(1);
});

test("last lease cancellation keeps its source, while a late old completion cannot relabel a replacement", async () => {
  const entered = deferred(),
    gate = deferred<string>();
  const h = harness(
    makeBook([
      async () => {
        entered.resolve();
        return gate.promise;
      },
    ]),
  );
  const original = causalActor("user"),
    cancel = reactionActor("plugin:cancel", "cancel", actorCause(original)!);
  const signal = new AbortController();
  const pending = h.repo
    .prepare("book", { origin: original, signal: signal.signal, cancellationOrigin: () => cancel })
    .catch((error) => error);
  await entered.promise;
  signal.abort();
  await pending;
  expect(actorCause(h.changes.at(-1)!)?.steps).toContain("cancel");
  const replacement = causalActor("user");
  h.book(makeBook([async () => prose]));
  await h.repo.prepare("book", { origin: replacement });
  const count = h.changes.length;
  gate.resolve(prose + " obsolete");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(h.changes).toHaveLength(count);
  expect(actorCause(h.changes.at(-1)!)?.root).toBe(actorCause(replacement)!.root);
});

test("status reads never start extraction or fetch missing source; missing is not textless", async () => {
  const h = harness();
  expect((await h.repo.snapshot("book")).status).toBe("unprepared");
  h.source({ format: "pdf", contentVersion: null });
  expect(await h.repo.snapshot("book")).toMatchObject({ status: "unavailable", text: "unknown" });
  await expect(h.repo.ensure("book")).rejects.toMatchObject({ code: "library/content-unavailable" });
  expect(h.parses()).toBe(0);
  expect(h.saved()).toBeNull();
  expect(h.sourceReads.slice(0, 2)).toEqual([false, false]);
  h.exists(false);
  await expect(h.repo.snapshot("book")).rejects.toMatchObject({ code: "library/book-not-found" });
  await expect(h.repo.ensure("book")).rejects.toMatchObject({ code: "library/book-not-found" });
});

test("cancelling one explicit request preserves another explicit or cold-reader lease", async () => {
  for (const keepReader of [false, true]) {
    const entered = deferred(),
      resume = deferred<string>(),
      joined = deferred();
    const h = harness(
      makeBook([
        async () => {
          entered.resolve();
          return resume.promise;
        },
      ]),
    );
    h.source({ format: "pdf", contentVersion: "sha256:a" });
    const cancelled = new AbortController();
    const first = h.repo.prepare("book", { signal: cancelled.signal }).catch((error) => error);
    await entered.promise;
    const second = keepReader ? h.repo.ensure("book") : h.repo.prepare("book", { progress: () => joined.resolve() });
    if (keepReader) await second;
    else await joined.promise;
    cancelled.abort(new AppError("library/text-cancelled", "cancelled only first"));
    expect(await first).toMatchObject({ code: "library/text-cancelled" });
    expect(h.signals[0]!.aborted).toBe(false);
    expect(h.parses()).toBe(1);
    resume.resolve(prose);
    await h.repo.prepare("book");
    if (!keepReader) expect(await second).toMatchObject({ status: "ready" });
    expect((await h.repo.snapshot("book")).status).toBe("ready");
  }
});

test("last consumer cancellation blocks late publication and permits a fresh request", async () => {
  const entered = deferred(),
    resume = deferred<string>();
  const h = harness(
    makeBook([
      async () => {
        entered.resolve();
        return resume.promise;
      },
    ]),
  );
  const controller = new AbortController();
  const first = h.repo.prepare("book", { signal: controller.signal }).catch((error) => error);
  await entered.promise;
  controller.abort(new AppError("library/text-cancelled", "cancel"));
  expect(await first).toMatchObject({ code: "library/text-cancelled" });
  expect(h.signals[0]!.aborted).toBe(true);
  h.book(makeBook([async () => prose + " fresh"]));
  await h.repo.prepare("book");
  resume.resolve(prose + " stale");
  await Promise.resolve();
  await Promise.resolve();
  expect(await h.publishedText()).toContain("fresh");
});

test("rebuild rereads a complete index, rejects busy work, and cancelled preflight does not parse", async () => {
  const h = harness();
  await h.repo.prepare("book");
  h.book(makeBook([async () => prose + " rebuilt"]));
  expect(await h.chapterText()).not.toContain("rebuilt");
  expect(await h.repo.prepare("book", { rebuild: true })).toMatchObject({ status: "ready" });
  expect(h.parses()).toBe(2);
  expect(await h.chapterText()).toContain("rebuilt");
  const entered = deferred(),
    resume = deferred<string>();
  h.book(
    makeBook([
      async () => {
        entered.resolve();
        return resume.promise;
      },
    ]),
  );
  const busy = h.repo.prepare("book", { rebuild: true });
  await entered.promise;
  await expect(h.repo.prepare("book", { rebuild: true })).rejects.toMatchObject({ code: "library/text-busy" });
  expect(await h.repo.persisted("book")).toBeNull();
  resume.resolve(prose);
  await busy;
  const aborted = new AbortController();
  aborted.abort(new AppError("library/text-cancelled", "cancel"));
  await expect(h.repo.prepare("book", { rebuild: true, signal: aborted.signal })).rejects.toMatchObject({
    code: "library/text-cancelled",
  });
  expect(h.parses()).toBe(3);
});

test("successful empty reads alone prove textless; short text is not an image-only verdict", async () => {
  const empty = harness(makeBook([async () => " ", async () => ""]));
  expect(listed(await empty.repo.ensure("book"))).toEqual([]);
  expect(await empty.repo.snapshot("book")).toMatchObject({
    status: "ready",
    text: "textless",
    progress: { total: 2, completed: 2, failed: 0 },
  });
  await empty.repo.ensure("book");
  expect(empty.parses()).toBe(1);
  const short = harness(makeBook([async () => "短正文"]));
  expect(listed(await short.repo.ensure("book"))).toEqual([]);
  expect(await short.repo.snapshot("book")).toMatchObject({ status: "ready", text: "available", chapterCount: 0 });
});

test("failed sections are retained as failures and only successful pieces resume", async () => {
  let broken = true;
  const calls = [0, 0, 0];
  const h = harness(
    makeBook(
      calls.map((_, i) => async () => {
        calls[i]++;
        if (i === 1 && broken) throw new AppError("fs/permission", "no read");
        return prose;
      }),
    ),
  );
  await expect(h.repo.ensure("book")).rejects.toMatchObject({ code: "fs/permission" });
  expect(await h.repo.persisted("book")).toBeNull();
  expect(await h.repo.snapshot("book")).toMatchObject({
    status: "partial",
    text: "available",
    chapterCount: 0,
    errorCode: "fs/permission",
    progress: { total: 3, completed: 2, failed: 1, unsupported: 0 },
  });
  broken = false;
  expect(listed(await h.repo.ensure("book")).length).toBeGreaterThan(0);
  expect(calls).toEqual([1, 2, 1]);
  expect((await h.repo.snapshot("book")).status).toBe("ready");
  expect(h.warnings.length).toBe(2);
});

test("five consecutive failures stop work without losing earlier pieces or claiming unvisited sections", async () => {
  let broken = true;
  const calls = Array.from({ length: 65 }, () => 0);
  const h = harness(
    makeBook(
      calls.map((_, i) => async () => {
        calls[i]++;
        if (broken && i >= 27 && i < 32) throw Error("reader lost");
        return prose;
      }),
    ),
  );
  await expect(h.repo.ensure("book")).rejects.toMatchObject({ code: "library/text-extraction-failed" });
  expect(await h.repo.snapshot("book")).toMatchObject({
    status: "partial",
    progress: { completed: 27, failed: 5, total: 65 },
  });
  expect(calls[32]).toBe(0);
  broken = false;
  await h.repo.ensure("book");
  expect(calls.slice(0, 27).every((n) => n === 1)).toBe(true);
  expect(calls.slice(27, 32).every((n) => n === 2)).toBe(true);
  expect(calls.slice(32).every((n) => n === 1)).toBe(true);
});

test("unsupported or absent linear sections cannot masquerade as successfully read blank sections", async () => {
  for (const book of [{ sections: [] }, { sections: [{ id: "unsupported" }] }, { sections: [{ linear: "no" }] }]) {
    const h = harness(book as FoliateBook);
    await expect(h.repo.ensure("book")).rejects.toMatchObject({ code: "library/text-unsupported" });
    expect(await h.repo.snapshot("book")).toMatchObject({ status: "unsupported", text: "unknown" });
  }
  const virtual = harness();
  virtual.source({ format: "virtual", contentVersion: null, available: true });
  expect(await virtual.repo.snapshot("book")).toMatchObject({ status: "unprepared", text: "unknown" });
  await expect(virtual.repo.ensure("book")).rejects.toMatchObject({ code: "library/content-unavailable" });
  expect(virtual.parses()).toBe(0);
});

test("preparing persists until the exact durable write completes; read failures remain errors", async () => {
  const h = harness();
  const entered = deferred(),
    save = deferred();
  h.beforeWrite(async () => {
    entered.resolve();
    await save.promise;
  });
  const work = h.repo.ensure("book");
  await entered.promise;
  expect((await h.repo.snapshot("book")).status).toBe("preparing");
  h.writeError(new AppError("db/locked", "busy"));
  save.resolve();
  await expect(work).rejects.toMatchObject({ code: "db/locked" });
  expect(await h.repo.snapshot("book")).toMatchObject({ status: "error", errorCode: "db/locked" });
  expect(await h.repo.persisted("book")).toBeNull();
  h.writeError();
  await h.repo.ensure("book");
  expect((await h.repo.snapshot("book")).status).toBe("ready");
  h.sourceError(new AppError("db/locked", "busy"));
  await expect(h.repo.snapshot("book")).rejects.toMatchObject({ code: "db/locked" });
});

test("concurrent readers share extraction, and cold PDF queries see completed cache and background failures", async () => {
  const entered = deferred(),
    resume = deferred<string>();
  const h = harness(
    makeBook([
      async () => {
        entered.resolve();
        return resume.promise;
      },
    ]),
  );
  h.source({ format: "pdf", contentVersion: "sha256:a" });
  expect(listed(await h.repo.ensure("book"))).toEqual([]);
  await entered.promise;
  const wait = h.repo.ensure("book", true);
  expect(listed(await h.repo.ensure("book"))).toEqual([]);
  expect(h.parses()).toBe(1);
  resume.resolve(prose);
  const chapters = listed(await wait);
  expect(chapters).toHaveLength(1);
  expect(listed(await h.repo.ensure("book"))).toEqual(chapters);
  expect(h.parses()).toBe(1);
  const bad = harness(
    makeBook([
      async () => {
        throw Error("parse read");
      },
    ]),
  );
  bad.source({ format: "pdf", contentVersion: "sha256:a" });
  await bad.repo.ensure("book");
  await expect(bad.repo.ensure("book", true)).rejects.toMatchObject({ code: "library/text-extraction-failed" });
  expect(await bad.repo.snapshot("book")).toMatchObject({ status: "partial", text: "unknown" });
});

test("waiting for a text ends at its limit or with its caller, and the extraction goes on", async () => {
  const resume = deferred<string>();
  const h = harness(makeBook([() => resume.promise]));
  h.source({ format: "pdf", contentVersion: "sha256:a" });
  expect(await h.repo.awaitText("book", 5)).toMatchObject({ status: "preparing", text: "unknown", chapterCount: 0 });
  const stopped = new AbortController();
  const waiting = h.repo.awaitText("book", 60_000, { signal: stopped.signal });
  stopped.abort(new Error("reader stopped the reply"));
  await expect(waiting).rejects.toThrow("reader stopped the reply");
  const next = h.repo.awaitText("book", 60_000);
  resume.resolve(prose);
  expect(await next).toMatchObject({ status: "ready", text: "available", chapterCount: 1 });
  expect(await h.repo.awaitText("book", 0)).toMatchObject({ status: "ready" });
  expect(h.parses()).toBe(1);
  expect(h.signals[0]!.aborted).toBe(false);

  const broken = deferred<string>();
  const bad = harness(makeBook([() => broken.promise.then(() => Promise.reject(Error("parse read")))]));
  bad.source({ format: "pdf", contentVersion: "sha256:a" });
  expect(await bad.repo.awaitText("book", 5)).toMatchObject({ status: "preparing" });
  const failing = bad.repo.awaitText("book", 60_000);
  broken.resolve("");
  await expect(failing).rejects.toMatchObject({ code: "library/text-extraction-failed" });
});

test("a retry verifying a durable finalized record clears a previous in-process failure", async () => {
  const complete = harness();
  await complete.repo.ensure("book");
  const h = harness();
  h.writeError(new AppError("db/locked", "write acknowledgement failed"));
  await expect(h.repo.ensure("book")).rejects.toMatchObject({ code: "db/locked" });
  h.seed(complete.saved());
  expect((await h.repo.snapshot("book")).status).toBe("error");
  await h.repo.ensure("book");
  expect(await h.repo.snapshot("book")).toMatchObject({ status: "ready", text: "available" });
  expect((await h.repo.snapshot("book")).errorCode).toBeUndefined();
  expect(h.parses()).toBe(1);
});

test("a last-section checkpoint is not a finalized index, including after repository restart", async () => {
  const calls = Array.from({ length: 25 }, () => 0);
  const book = makeBook(
    calls.map((_, i) => async () => {
      calls[i]++;
      return prose;
    }),
  );
  const h = harness(book);
  h.beforeWrite(async (name) => {
    if (name === "finalize") throw new AppError("db/locked", "final index write failed");
  });
  await expect(h.repo.ensure("book")).rejects.toMatchObject({ code: "db/locked" });
  expect(h.saved()?.run.finalized).toBe(false);
  expect(await h.repo.persisted("book")).toBeNull();
  expect(await h.repo.snapshot("book")).toMatchObject({ status: "partial", progress: { total: 25, completed: 25 } });
  const restarted = harness(book);
  restarted.seed(h.saved());
  expect((await restarted.repo.snapshot("book")).status).toBe("partial");
  expect(listed(await restarted.repo.ensure("book")).length).toBeGreaterThan(0);
  expect(calls.every((n) => n === 1)).toBe(true);
  expect(await restarted.repo.snapshot("book")).toMatchObject({ status: "ready", text: "available" });
});

test("source changes invalidate old in-flight results and completed caches", async () => {
  const entered = deferred(),
    resume = deferred<string>();
  const h = harness(
    makeBook([
      async () => {
        entered.resolve();
        return resume.promise;
      },
    ]),
  );
  const old = h.repo.ensure("book").catch((error) => error);
  await entered.promise;
  h.source({ format: "fb2", contentVersion: "sha256:b" });
  h.book(makeBook([async () => prose + " new"]));
  const fresh = await h.repo.ensure("book");
  resume.resolve(prose + " old");
  expect(await old).toMatchObject({ code: "reader/stale-location" });
  expect(await h.repo.persisted("book")).toEqual(fresh);
  h.source({ format: "fb2", contentVersion: "sha256:c" });
  expect((await h.repo.snapshot("book")).status).toBe("unprepared");
  expect(await h.repo.persisted("book")).toBeNull();
});

test("deletion while a section or write is pending cannot resurrect a derived record", async () => {
  for (const stage of ["read", "write"]) {
    const entered = deferred(),
      resume = deferred();
    const h = harness(
      makeBook([
        async () => {
          if (stage === "read") {
            entered.resolve();
            await resume.promise;
          }
          return prose;
        },
      ]),
    );
    if (stage === "write")
      h.beforeWrite(async () => {
        entered.resolve();
        await resume.promise;
      });
    const work = h.repo.ensure("book").catch((error) => error);
    await entered.promise;
    h.exists(false);
    const remove = h.repo.remove("book");
    resume.resolve();
    await remove;
    expect(await work).toMatchObject({ code: "library/book-not-found" });
    expect(h.saved()).toBeNull();
  }
});

test("text of another source or an unpublished run is never trusted as terminal", async () => {
  const h = harness();
  await h.repo.ensure("book");
  const good = structuredClone(h.saved()!);
  for (const change of [
    (stored: Stored) => {
      stored.run.contentVersion = "sha256:old";
    },
    (stored: Stored) => {
      stored.run.finalized = false;
    },
  ]) {
    const value = structuredClone(good);
    change(value);
    h.seed(value);
    expect((await h.repo.snapshot("book")).status).not.toBe("ready");
    expect(await h.repo.persisted("book")).toBeNull();
  }
  h.seed(good);
  expect(listed(await h.repo.persisted("book"))).toHaveLength(1);
});

test("resuming a paused rebuild preserves completed sections and rejects the old parser's late result", async () => {
  const { BookTextTaskOwner } = await import("./book-text-tasks");
  const h = harness();
  await h.repo.prepare("book");
  const entered = deferred(),
    oldRead = deferred<string>();
  let firstReads = 0,
    secondReads = 0;
  h.book(
    makeBook([
      ...Array.from({ length: 25 }, () => async () => {
        firstReads++;
        return prose;
      }),
      async () => {
        if (++secondReads === 1) {
          entered.resolve();
          return oldRead.promise;
        }
        return `${prose} Resumed section.`;
      },
    ]),
  );
  const owner = new BookTextTaskOwner(h.repo, () => {});
  const task = await owner.start("book", { rebuild: true });
  await entered.promise;
  expect(owner.pause("book", task.taskId).status).toBe("paused");
  expect(h.signals.at(-1)!.aborted).toBe(true);
  owner.resume("book", task.taskId);
  await h.repo.prepare("book");
  expect(firstReads).toBe(25);
  expect(secondReads).toBe(2);
  expect(owner.get("book", task.taskId).status).toBe("completed");
  const committed = serialized(h.saved());
  oldRead.resolve("Obsolete content");
  await Bun.sleep(0);
  expect(serialized(h.saved())).toBe(committed);
  expect(owner.get("book", task.taskId).status).toBe("completed");
  owner.dispose();
});

test("shared extraction inherits live consumer priority and cancellation downgrades only that lease", async () => {
  const gates = new Map<string, ReturnType<typeof deferred<string>>>();
  const entered: string[] = [],
    priorities = new Map<string, "normal" | "background">();
  const repo = new BookTextRepository({
    source: async () => ({ format: "txt", contentVersion: "v" }),
    storage: createMemoryBookTextStorage(),
    warn: () => {},
    yieldToReader: async () => {},
    content: async (id, _version, _signal, read) => {
      const book = makeBook([
        async () => {
          entered.push(id);
          return gates.get(id)!.promise;
        },
      ]);
      return read(book, await buildChapterMap(book));
    },
  });
  const requests: Promise<unknown>[] = [];
  const start = (id: string, priority: "normal" | "background", signal?: AbortSignal) => {
    if (!gates.has(id)) gates.set(id, deferred<string>());
    priorities.set(id, priority);
    const request = repo.prepare(id, { signal, priority: () => priorities.get(id)! });
    requests.push(request.catch((e) => e));
    return request;
  };
  const settle = async () => {
    for (let i = 0; i < 45; i++) await Promise.resolve();
  };
  // start() records each request's outcome in `requests`; the returned promise is not needed here.
  void start("a", "normal");
  void start("b", "normal");
  await settle();
  expect(entered).toEqual(["a", "b"]);
  void start("shared", "background");
  void start("other", "normal");
  await settle();
  const high = new AbortController();
  requests.push(repo.prepare("shared", { signal: high.signal, priority: () => "normal" }).catch((e) => e));
  await settle();
  // Cancelling its high-priority consumer must not cancel the background owner.
  high.abort(Error("reader left"));
  await settle();
  gates.get("a")!.resolve(prose);
  await settle();
  expect(entered.at(-1)).toBe("other");
  gates.get("b")!.resolve(prose);
  await settle();
  expect(entered.at(-1)).toBe("shared");
  expect(entered.filter((id) => id === "shared")).toHaveLength(1);
  for (const gate of gates.values()) gate.resolve(prose);
  await Promise.all(requests);
});

test("virtual content uses the same durable index and validates generation changes even when bytes match", async () => {
  const h = harness();
  h.source({ format: "virtual", contentVersion: "virtual:sha256:a", revision: "provider-1" });
  expect(await h.repo.prepare("book")).toMatchObject({ status: "ready", text: "available" });
  expect(await h.publishedText()).toBe(prose);
  expect(h.parses()).toBe(1);
  h.source({ format: "virtual", contentVersion: null, available: true, revision: "provider-2" });
  expect((await h.repo.snapshot("book")).status).toBe("unprepared");
  expect(await h.repo.persisted("book")).toBeNull();
  // A fresh provider must first resolve content; equal resolved bytes may reuse
  // the durable index, but a previous in-flight generation cannot publish.
  h.source({ format: "virtual", contentVersion: "virtual:sha256:a", revision: "provider-2" });
  expect(await h.repo.prepare("book")).toMatchObject({ status: "ready" });
  expect(h.parses()).toBe(1);
  const entered = deferred(),
    gate = deferred<string>();
  h.book(
    makeBook([
      async () => {
        entered.resolve();
        return gate.promise;
      },
    ]),
  );
  const pending = h.repo.prepare("book", { rebuild: true }).catch((e) => e);
  await entered.promise;
  h.source({ format: "virtual", contentVersion: "virtual:sha256:a", revision: "provider-3" });
  gate.resolve(prose);
  expect(await pending).toMatchObject({ code: "reader/stale-location" });
  expect(await h.repo.persisted("book")).toBeNull();
});

test("preparation conditions never parse or change text, and actual rebuild admission rechecks busy sources", async () => {
  const entered = deferred(),
    gate = deferred<string>();
  const h = harness(
    makeBook([
      async () => {
        entered.resolve();
        return gate.promise;
      },
    ]),
  );
  expect(await h.repo.preparationConditions("book", true)).toContainEqual(
    expect.objectContaining({ reason: "source-version-known" }),
  );
  expect(h.parses()).toBe(0);
  expect(h.saved()).toBeNull();
  expect(h.sourceReads.every((fetch) => !fetch)).toBe(true);
  const working = h.repo.prepare("book");
  await entered.promise;
  expect(await h.repo.preparationConditions("book", true)).toContainEqual(
    expect.objectContaining({ reason: "text-rebuild-busy" }),
  );
  await expect(h.repo.prepare("book", { rebuild: true })).rejects.toMatchObject({ code: "library/text-busy" });
  gate.resolve(prose);
  await working;
  h.source({ format: "virtual", contentVersion: null, available: true, revision: "registered" });
  expect(await h.repo.preparationConditions("book")).toContainEqual(
    expect.objectContaining({ state: "unknown", reason: "book-content-load-not-checked" }),
  );
  h.source({ format: "virtual", contentVersion: null, available: false, revision: "removed" });
  await expect(h.repo.prepare("book")).rejects.toMatchObject({ code: "library/content-unavailable" });
  expect(h.parses()).toBe(1);
});

test("missing local source checks retrieval conditions without retrieval, and retires changed or cancelled reads", async () => {
  const gate = Promise.withResolvers<void>();
  let wait = false,
    version: string | null = null,
    sourceReads = 0,
    fetched = 0;
  const repo = new BookTextRepository({
    source: async (_id, fetch) => {
      sourceReads++;
      if (fetch) fetched++;
      return { format: "epub", contentVersion: version };
    },
    retrievalConditions: async () => {
      if (wait) await gate.promise;
      return [
        {
          kind: "account",
          state: "unconfigured",
          reason: "source-sync-credentials-missing",
          errorCode: "library/content-unavailable",
        },
      ];
    },
    storage: new Proxy({} as BookTextStorage, {
      get: () => async () => {
        throw Error("must not touch extracted text");
      },
    }),
    content: async () => {
      throw Error("must not parse");
    },
    yieldToReader: async () => {},
    warn() {},
    changed() {},
  });
  expect(await repo.preparationConditions("book")).toContainEqual(
    expect.objectContaining({ reason: "source-sync-credentials-missing" }),
  );
  await expect(repo.prepare("book")).rejects.toMatchObject({ code: "library/content-unavailable" });
  expect(fetched).toBe(0);
  wait = true;
  const pending = repo.preparationConditions("book");
  await Bun.sleep(0);
  version = "changed";
  gate.resolve();
  await expect(pending).rejects.toMatchObject({ code: "reader/stale-location" });
  const abort = new AbortController();
  abort.abort(new Error("retired"));
  const before = sourceReads;
  await expect(repo.preparationConditions("book", false, abort.signal)).rejects.toThrow("retired");
  expect(sourceReads).toBe(before);
});

test("last-lease cancellation can await physical parser cleanup", async () => {
  const entered = deferred(),
    gate = deferred();
  const h = harness(
    makeBook([
      async () => {
        entered.resolve();
        await gate.promise;
        return prose;
      },
    ]),
  );
  const controller = new AbortController();
  let finished = false;
  const work = h.repo.prepare("book", { signal: controller.signal, drainOnCancel: true }).then(
    (value) => {
      finished = true;
      return value;
    },
    (error) => {
      finished = true;
      return error;
    },
  );
  await entered.promise;
  controller.abort(new AppError("library/text-cancelled", "cancel"));
  await Promise.resolve();
  await Promise.resolve();
  expect(finished).toBe(false);
  expect(h.signals[0]!.aborted).toBe(true);
  gate.resolve();
  expect(await work).toMatchObject({ code: "library/text-cancelled" });
  // The section in flight was not finished, so nothing was read or published.
  expect(h.saved()?.pieces.size ?? 0).toBe(0);
  expect(await h.repo.persisted("book")).toBeNull();
});

test("a published chapter list is read once until this repository writes or removes it", async () => {
  const h = harness();
  await h.repo.prepare("book");
  const before = h.listReads();
  expect(listed(await h.repo.persisted("book"))).toHaveLength(1);
  expect((await h.repo.snapshot("book")).status).toBe("ready");
  expect(listed(await h.repo.ensure("book"))).toHaveLength(1);
  expect(await h.chapterText()).toBe(prose);
  expect(h.listReads() - before).toBeLessThanOrEqual(1);
  await h.repo.remove("book");
  expect(await h.repo.persisted("book")).toBeNull();
  await h.repo.prepare("book", { rebuild: true });
  expect(listed(await h.repo.persisted("book"))).toHaveLength(1);
  h.source({ format: "fb2", contentVersion: "sha256:b" });
  expect(await h.repo.persisted("book")).toBeNull();
});

test("opening reads the navigation stored with the book's published text, and only for its source", async () => {
  const h = harness();
  await h.repo.prepare("book");
  // The book's own navigation needed no repair.
  expect(await h.repo.persistedNavigation("book")).toBeNull();
  const outline = [{ label: "One", href: "one.xhtml" }];
  const repaired = structuredClone(h.saved()!);
  repaired.run.outline = outline;
  h.seed(repaired);
  expect(await h.repo.persistedNavigation("book")).toEqual(outline);
  // Another source revision: that navigation is not its own.
  h.source({ format: "fb2", contentVersion: "sha256:b" });
  expect(await h.repo.persistedNavigation("book")).toBeNull();
  h.source({ format: "fb2", contentVersion: "sha256:a" });
  // Removing the book's text forgets it.
  await h.repo.remove("book");
  expect(await h.repo.persistedNavigation("book")).toBeNull();
});

test("an unextracted or partly extracted book has no stored navigation", async () => {
  const gate = deferred<string>();
  const entered = deferred();
  const h = harness(
    makeBook([
      async () => prose,
      async () => {
        entered.resolve();
        return gate.promise;
      },
    ]),
  );
  expect(await h.repo.persistedNavigation("book")).toBeNull();
  const pending = h.repo.prepare("book");
  await entered.promise;
  expect(await h.repo.persistedNavigation("book")).toBeNull();
  gate.resolve(prose);
  await pending;
  expect(h.saved()?.run.finalized).toBe(true);
  expect(await h.repo.persistedNavigation("book")).toBeNull();
});

test("a chapter read across a rebuild retries once on the new generation; a removed text reads nothing", async () => {
  const h = harness(makeBook([async () => prose + " first"]));
  expect(await h.chapterText()).toContain("first");
  const old = (await h.repo.persisted("book"))!;
  h.book(makeBook([async () => prose + " second"]));
  await h.repo.prepare("book", { rebuild: true });
  expect((await h.repo.persisted("book"))!.generation).not.toBe(old.generation);
  expect(await h.chapterText()).toContain("second");
  await h.repo.remove("book");
  expect(await h.publishedText()).toBeUndefined();
});
