import { expect, test } from "bun:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { AppError } from "@read-aware/core";
import { createInMemoryDeps } from "../testing/fixtures";
import { digestMissingChapters } from "./digest-run";
import { digestBookCatchUp, digestBookTick } from "./graph-upkeep";
import { DigestCallFailed, extractChapterDigest, DIGEST_VERSION } from "./chapter-digest";

const model = { id: "fixture" } as Model<Api>;
const reply = () => fauxAssistantMessage('{"summary":"A chapter","characters":[],"relations":[]}');
const fixture = () =>
  createInMemoryDeps({
    books: [{ id: "b", title: "Book", status: "finished", narrativity: "narrative", spoilerSensitive: true }],
    chapters: {
      b: Array.from({ length: 5 }, (_, index) => ({
        title: `Chapter ${index}`,
        text: `Text ${index}`,
        hrefs: [`ch${index}`],
      })),
    },
  });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test("catch-up passes empty and failing predecessors once, reports partial, then retries only missing rows", async () => {
  const { deps } = fixture(),
    original = deps.bookText.getChapterText,
    attempted: number[] = [],
    warnings: unknown[] = [];
  deps.log = {
    warn: (...args) => {
      warnings.push(args);
    },
    error() {},
  };
  deps.bookText.getChapterText = async (id, index) => {
    attempted.push(index);
    if (index === 0) return "";
    if (index === 1) throw new AppError("db/locked", "PRIVATE");
    return original(id, index);
  };
  const report = await digestBookCatchUp({ deps, bookId: "b", model, concurrency: 2, complete: async () => reply() });
  expect(report).toEqual({
    status: "partial",
    eligible: 5,
    attempted: 5,
    digested: 3,
    remaining: 2,
    emptyChapters: [0],
    failures: [{ chapterIndex: 1, errorCode: "db/locked" }],
  });
  expect(attempted.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  expect(warnings).toHaveLength(1);
  deps.bookText.getChapterText = original;
  const retry = await digestBookCatchUp({ deps, bookId: "b", model, complete: async () => reply() });
  expect(retry).toMatchObject({ status: "complete", attempted: 2, digested: 2, remaining: 0 });
  expect(
    await digestBookCatchUp({
      deps,
      bookId: "b",
      model,
      complete: async () => {
        throw Error("Must not infer");
      },
    }),
  ).toMatchObject({ status: "complete", attempted: 0 });
});

test("read failures, unknown bounds and no TOC never report backlog complete", async () => {
  const { deps, stores } = fixture();
  deps.bookText.getToc = async () => {
    throw new AppError("db/locked", "PRIVATE");
  };
  await expect(digestBookTick({ deps, bookId: "b", model, complete: async () => reply() })).rejects.toMatchObject({
    code: "db/locked",
  });
  deps.bookText.getToc = async () => [];
  expect(await digestBookTick({ deps, bookId: "b", model, complete: async () => reply() })).toMatchObject({
    status: "unavailable",
    reason: "no-toc",
  });
  stores.books[0]!.status = "reading";
  expect(await digestBookTick({ deps, bookId: "b", model, complete: async () => reply() })).toMatchObject({
    status: "unavailable",
    reason: "boundary-unknown",
  });
  await expect(digestBookTick({ deps, bookId: "missing", model, complete: async () => reply() })).rejects.toMatchObject(
    { code: "reader/book-not-found" },
  );
});

test("incomplete automatic classification remains partial without persisting its non-stop answer", async () => {
  const { deps, stores } = fixture();
  stores.books[0]!.narrativity = undefined;
  let calls = 0;
  const report = await digestBookCatchUp({
    deps,
    bookId: "b",
    model,
    complete: async () =>
      calls++ === 0
        ? { ...fauxAssistantMessage('{"narrativity":"expository","confidence":0.99}'), stopReason: "length" }
        : reply(),
  });
  expect(stores.books[0]!.narrativity).toBeUndefined();
  expect(report).toMatchObject({ status: "partial", reason: "classification-pending", digested: 5, remaining: 0 });
  expect((await deps.bookMemory.listDigests("b")).every((d) => d.flavor === "narrative")).toBe(true);
});

test("model termination/invalid payload and write failures stay pending without losing sibling successes", async () => {
  const { deps } = fixture(),
    save = deps.bookMemory.saveDigest;
  deps.bookMemory.saveDigest = async (id, digest, revision, signal) => {
    if (digest.chapterIndex === 2) throw new AppError("db/locked", "PRIVATE");
    await save(id, digest, revision, signal);
  };
  const report = await digestBookCatchUp({
    deps,
    bookId: "b",
    model,
    concurrency: 3,
    complete: async (_model, context) => {
      const text = JSON.stringify(context.messages);
      if (text.includes("chapterIndex (not a printed chapter number): 0")) return { ...reply(), stopReason: "length" };
      if (text.includes("chapterIndex (not a printed chapter number): 1")) return fauxAssistantMessage("null");
      return reply();
    },
  });
  expect(report).toMatchObject({
    status: "partial",
    attempted: 5,
    digested: 2,
    remaining: 3,
    failures: [
      { chapterIndex: 0, errorCode: "ai/provider" },
      { chapterIndex: 1, errorCode: "ai/provider" },
      { chapterIndex: 2, errorCode: "db/locked" },
    ],
  });
  expect((await deps.bookMemory.listDigests("b")).map((d) => d.chapterIndex).sort((a, b) => a - b)).toEqual([3, 4]);
});

test("repaired early chapters never receive later stored names or aliases", async () => {
  const { deps } = fixture();
  await deps.bookMemory.saveDigest(
    "b",
    {
      chapterIndex: 4,
      summary: "Future",
      characters: [{ name: "FUTURE_SECRET", aliases: ["FUTURE_ALIAS"] }],
      relations: [],
      digestVersion: DIGEST_VERSION,
      flavor: "narrative",
    },
    (await deps.bookMemory.inspectDigest("b", 4))!.revision,
  );
  const report = await digestMissingChapters({
    ...deps,
    bookId: "b",
    beforeChapterIndex: 5,
    maxChapters: 1,
    model,
    complete: async (_model, context) => {
      expect(context.systemPrompt).not.toContain("FUTURE_SECRET");
      expect(context.systemPrompt).not.toContain("FUTURE_ALIAS");
      return reply();
    },
  });
  expect(report).toMatchObject({ status: "partial", digested: 1, remaining: 3 });
});

test("cancellation drains active work, prevents late saves/new chapters and preserves an already dispatched write", async () => {
  const { deps } = fixture(),
    controller = new AbortController(),
    started = deferred(),
    release = deferred();
  let calls = 0;
  const task = digestBookCatchUp({
    deps,
    bookId: "b",
    model,
    concurrency: 2,
    signal: controller.signal,
    complete: async () => {
      if (++calls === 2) started.resolve();
      await release.promise;
      return reply();
    },
  });
  let settled = false;
  void task.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await started.promise;
  controller.abort(new AppError("memory/cancelled", "Cancelled"));
  await Promise.resolve();
  expect(settled).toBe(false);
  release.resolve();
  await expect(task).rejects.toMatchObject({ code: "memory/cancelled" });
  expect(calls).toBe(2);
  expect(await deps.bookMemory.listDigests("b")).toHaveLength(0);

  const saving = deferred(),
    commit = deferred(),
    second = new AbortController(),
    save = deps.bookMemory.saveDigest;
  deps.bookMemory.saveDigest = async (id, digest, revision) => {
    saving.resolve();
    await commit.promise;
    await save(id, digest, revision);
  };
  const dispatched = digestBookCatchUp({
    deps,
    bookId: "b",
    model,
    signal: second.signal,
    complete: async () => reply(),
  });
  await saving.promise;
  second.abort();
  commit.resolve();
  await expect(dispatched).rejects.toBeDefined();
  expect(await deps.bookMemory.listDigests("b")).toHaveLength(1);
});

test("pre-cancel and invalid budgets do no IO; non-stop model responses never become digests", async () => {
  const { deps } = fixture(),
    controller = new AbortController();
  controller.abort();
  deps.bookText.getToc = async () => {
    throw Error("Must not read");
  };
  await expect(
    digestBookCatchUp({ deps, bookId: "b", model, signal: controller.signal, complete: async () => reply() }),
  ).rejects.toBeDefined();
  for (const concurrency of [0, -1, 1.5, 17, Infinity, NaN])
    await expect(
      digestMissingChapters({
        ...deps,
        bookId: "b",
        model,
        concurrency,
        beforeChapterIndex: 5,
        complete: async () => reply(),
      }),
    ).rejects.toMatchObject({ code: "memory/invalid-input" });
  deps.library.getBook = async () => {
    throw Error("Must not read");
  };
  await expect(
    digestBookTick({ deps, bookId: "b", model, maxChapters: -1, complete: async () => reply() }),
  ).rejects.toMatchObject({ code: "memory/invalid-input" });
  for (const stopReason of ["aborted", "length", "toolUse"] as const)
    await expect(
      extractChapterDigest({
        model,
        chapterIndex: 0,
        chapterText: "Text",
        knownCharacters: [],
        complete: async () => ({ ...reply(), stopReason }),
      }),
    ).rejects.toMatchObject({ code: "ai/provider" });
  // A failed call keeps the provider's classification.
  const failed = extractChapterDigest({
    model,
    chapterIndex: 0,
    chapterText: "Text",
    knownCharacters: [],
    complete: async () => ({ ...reply(), stopReason: "error", errorMessage: "401 Unauthorized: invalid api key" }),
  });
  await expect(failed).rejects.toBeInstanceOf(DigestCallFailed);
  await expect(failed).rejects.toMatchObject({ code: "ai/auth", retryable: false });
});

test("a failed model call stops the pass, leaving the chapters not begun pending; a chapter too long does not", async () => {
  for (const fail of [
    async () => ({ ...reply(), stopReason: "error" as const, errorMessage: "401 Unauthorized: invalid api key" }),
    async (): Promise<ReturnType<typeof reply>> => {
      throw new TypeError("Importing a module script failed.");
    },
  ]) {
    const { deps } = fixture();
    let calls = 0;
    const report = await digestBookCatchUp({
      deps,
      bookId: "b",
      model,
      concurrency: 2,
      complete: async () => {
        calls++;
        return fail();
      },
    });
    expect(calls).toBeLessThanOrEqual(2);
    expect(report).toMatchObject({ status: "partial", reason: "provider-unavailable", digested: 0, remaining: 5 });
    expect(report.attempted).toBe(calls);
    expect(report.failures.length).toBe(calls);
    expect(await deps.bookMemory.listDigests("b")).toEqual([]);
  }
  const { deps } = fixture();
  const report = await digestBookCatchUp({
    deps,
    bookId: "b",
    model,
    concurrency: 1,
    complete: async (_model, context) =>
      JSON.stringify(context.messages).includes("chapterIndex (not a printed chapter number): 1")
        ? { ...reply(), stopReason: "error", errorMessage: "This model's maximum context length is 8192 tokens" }
        : reply(),
  });
  expect(report).toMatchObject({
    attempted: 5,
    digested: 4,
    failures: [{ chapterIndex: 1, errorCode: "ai/context-overflow" }],
  });
  expect(report.reason).toBeUndefined();
});

test("a zero chapter budget does not run automatic classification", async () => {
  const { deps, stores } = fixture();
  stores.books[0]!.narrativity = undefined;
  expect(
    await digestBookTick({
      deps,
      bookId: "b",
      model,
      maxChapters: 0,
      complete: async () => {
        throw Error("Must not infer");
      },
    }),
  ).toMatchObject({ status: "partial", reason: "classification-pending", attempted: 0, remaining: 5 });
  expect(stores.books[0]!.narrativity).toBeUndefined();
});

test("classification changing during inference rejects old-flavor output without rebasing its revision", async () => {
  const { deps } = fixture();
  const report = await digestBookTick({
    deps,
    bookId: "b",
    model,
    maxChapters: 1,
    complete: async () => {
      const before = (await deps.bookClassification.inspect("b"))!;
      await deps.bookClassification.change({
        bookId: "b",
        narrativity: "expository",
        expectedRevision: before.revision,
      });
      return reply();
    },
  });
  expect(report).toMatchObject({
    status: "partial",
    digested: 0,
    remaining: 5,
    failures: [{ chapterIndex: 0, errorCode: "memory/conflict" }],
  });
  expect(await deps.bookMemory.listDigests("b")).toHaveLength(0);
});

test("two independently generated candidates cannot both replace the same chapter and unrelated writes remain independent", async () => {
  const { deps } = fixture(),
    started = deferred(),
    release = deferred();
  let calls = 0;
  const run = () =>
    digestMissingChapters({
      ...deps,
      bookId: "b",
      beforeChapterIndex: 5,
      model,
      maxChapters: 1,
      complete: async () => {
        if (++calls === 2) started.resolve();
        await release.promise;
        return reply();
      },
    });
  const a = run(),
    b = run();
  await started.promise;
  release.resolve();
  const results = await Promise.all([a, b]);
  expect(results.map((r) => r.digested).sort((a, b) => a - b)).toEqual([0, 1]);
  expect(results.flatMap((r) => r.failures)).toEqual([{ chapterIndex: 0, errorCode: "memory/conflict" }]);
  const snapshot = (await deps.bookMemory.inspectDigest("b", 0))!;
  const other = (await deps.bookMemory.inspectDigest("b", 1))!;
  const digest = { chapterIndex: 1, summary: "Other", characters: [], relations: [], digestVersion: DIGEST_VERSION };
  await deps.bookMemory.saveDigest("b", digest, other.revision);
  expect((await deps.bookMemory.inspectDigest("b", 0))!.revision).toBe(snapshot.revision);
});

test("versioned digest reads retain provenance and never fall back to unversioned chapter text", async () => {
  const { deps } = fixture();
  const inspect = deps.bookMemory.inspectDigest;
  deps.bookMemory.inspectDigest = async (...args) => ({
    ...(await inspect(...args))!,
    contentVersion: "sha256:current",
  });
  deps.bookText.getSourceVersion = async () => "sha256:current";
  deps.bookText.getChapterText = async () => {
    throw Error("Unversioned path");
  };
  const reads: string[] = [];
  deps.bookText.getDigestChapter = async (_id, index, version) => {
    reads.push(version);
    return { text: `Current ${index}`, hrefs: [`current-${index}`] };
  };
  const report = await digestMissingChapters({
    bookId: "b",
    bookText: deps.bookText,
    bookMemory: deps.bookMemory,
    beforeChapterIndex: 5,
    maxChapters: 1,
    model,
    complete: async () => reply(),
  });
  expect(report.digested).toBe(1);
  expect(reads).toEqual(["sha256:current"]);
  expect((await deps.bookMemory.listDigests("b"))[0]).toMatchObject({
    contentVersion: "sha256:current",
    chapterHref: "current-0",
  });
  deps.bookText.getDigestChapter = async () => {
    throw new AppError("memory/conflict", "Prepared record belongs to another source");
  };
  const failed = await digestMissingChapters({
    bookId: "b",
    bookText: deps.bookText,
    bookMemory: deps.bookMemory,
    beforeChapterIndex: 5,
    maxChapters: 1,
    model,
    complete: async () => {
      throw Error("Must not infer");
    },
  });
  expect(failed.failures).toEqual([{ chapterIndex: 1, errorCode: "memory/conflict" }]);
});

test("digest input and model output budgets fail explicitly before persistence", async () => {
  let calls = 0;
  const base = {
    model,
    chapterIndex: 0,
    chapterText: "text",
    knownCharacters: [],
    complete: async (_model: unknown, _context: unknown, options?: { maxTokens?: number }) => {
      calls++;
      expect(options?.maxTokens).toBe(4096);
      return reply();
    },
  };
  await expect(extractChapterDigest({ ...base, chapterText: "x".repeat(2 * 1024 * 1024 + 1) })).rejects.toMatchObject({
    code: "memory/input-budget-exceeded",
  });
  await expect(extractChapterDigest({ ...base, knownCharacters: [{ name: "x".repeat(24001) }] })).rejects.toMatchObject(
    { code: "memory/input-budget-exceeded" },
  );
  expect(calls).toBe(0);
  await extractChapterDigest(base);
  expect(calls).toBe(1);
  await expect(
    extractChapterDigest({ ...base, complete: async () => fauxAssistantMessage("x".repeat(32001)) }),
  ).rejects.toMatchObject({ code: "memory/output-budget-exceeded" });
});

test("saved graph plan precedes execution and prepared output avoids a second model call", async () => {
  const { deps } = fixture(),
    entered = deferred(),
    persisted = deferred();
  const snapshot = await deps.bookMemory.inspectDigest("b", 0);
  const digest = await extractChapterDigest({
    model,
    chapterIndex: 0,
    chapterText: "Text",
    knownCharacters: [],
    complete: async () => reply(),
  });
  if (!snapshot || !digest) throw Error("Missing fixture");
  let restored = false;
  const work = digestMissingChapters({
    ...deps,
    bookId: "b",
    model,
    beforeChapterIndex: 1,
    rebuild: true,
    onPlan: async (chapters) => {
      expect(chapters).toEqual([0]);
      entered.resolve();
      await persisted.promise;
    },
    preparedDigest: async () => {
      restored = true;
      return { digest, revision: snapshot.revision };
    },
    complete: async () => {
      throw Error("Prepared output must not be regenerated");
    },
  });
  await entered.promise;
  expect(restored).toBe(false);
  expect(await deps.bookMemory.listDigests("b")).toHaveLength(0);
  persisted.resolve();
  expect(await work).toMatchObject({ status: "complete", digested: 1 });
  expect(restored).toBe(true);
});

test("an automatic pass over a backlog past its budget attempts nothing and says why", async () => {
  // Five 30k-character chapters count 20k each (the per-chapter cut): a 100k backlog.
  const { deps } = createInMemoryDeps({
    books: [{ id: "b", title: "Book", status: "finished", narrativity: "narrative", spoilerSensitive: true }],
    chapters: {
      b: Array.from({ length: 5 }, (_, index) => ({
        title: `C${index}`,
        text: "x".repeat(30_000),
        hrefs: [`c${index}`],
      })),
    },
  });
  let calls = 0;
  const complete = async () => {
    calls++;
    return reply();
  };
  const reports: unknown[] = [];
  const skipped = await digestBookCatchUp({
    deps,
    bookId: "b",
    model,
    complete,
    backlogChars: 99_999,
    onReport: (report) => reports.push(report),
  });
  expect(skipped).toEqual({
    status: "partial",
    reason: "backlog-over-budget",
    eligible: 5,
    attempted: 0,
    digested: 0,
    remaining: 5,
    emptyChapters: [],
    failures: [],
  });
  expect(reports).toEqual([skipped]);
  expect(
    await digestBookTick({ deps, bookId: "b", model, complete, maxChapters: 2, backlogChars: 99_999 }),
  ).toMatchObject({ reason: "backlog-over-budget", attempted: 0, remaining: 5 });
  expect(calls).toBe(0);
  expect(await deps.bookMemory.listDigests("b")).toEqual([]);

  // Explicit work is not automatic: targeted and rebuild passes ignore the budget.
  expect(await digestBookTick({ deps, bookId: "b", model, complete, targets: [0], backlogChars: 0 })).toMatchObject({
    attempted: 1,
    digested: 1,
  });
  expect(calls).toBe(1);

  // The budget counts only what is still pending: four chapters left, 80k fits.
  expect(await digestBookCatchUp({ deps, bookId: "b", model, complete, backlogChars: 80_000 })).toMatchObject({
    status: "complete",
    attempted: 4,
    digested: 4,
  });
  expect(calls).toBe(5);
});

test("a short backlog within the budget runs as before", async () => {
  const { deps } = fixture();
  let calls = 0;
  const report = await digestBookCatchUp({
    deps,
    bookId: "b",
    model,
    backlogChars: 1_000,
    complete: async () => {
      calls++;
      return reply();
    },
  });
  expect(report).toMatchObject({ status: "complete", attempted: 5, digested: 5 });
  expect(report.reason).toBeUndefined();
  expect(calls).toBe(5);
  await expect(
    digestBookTick({ deps, bookId: "b", model, complete: async () => reply(), backlogChars: -1 }),
  ).rejects.toMatchObject({ code: "memory/invalid-input" });
});

test("an unclassified book over the budget reports the skip, not the pending classification", async () => {
  const { deps } = createInMemoryDeps({
    books: [{ id: "b", title: "Book", status: "finished" }],
    chapters: { b: [{ title: "C0", text: "x".repeat(50), hrefs: ["c0"] }] },
  });
  const report = await digestBookTick({ deps, bookId: "b", model, complete: async () => reply(), backlogChars: 10 });
  expect(report).toMatchObject({ status: "partial", reason: "backlog-over-budget", attempted: 0 });
});
