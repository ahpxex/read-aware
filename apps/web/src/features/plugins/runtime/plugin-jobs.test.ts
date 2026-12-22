/**
 * `services.jobs` as a plugin calls it: saved plans of transactions and text
 * preparation, run by the plugin's own runner under its grants. The store
 * answers over IPC (`atomic-ipc.ts`, `book-text-ipc.ts`), so a lost reply, a
 * refused checkpoint or a restart is what the app itself would meet.
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { AtomicOperation, DurableJobPlan, DurableJobSnapshot, DurableJobStep } from "@read-aware/core";
import type { PluginBookAccess } from "@read-aware/plugin-types";
import { bindVirtualBook, unbindVirtualBook } from "@/features/plugins/lib/virtual-books";
import { readingRuntime } from "@/domain/reading-runtime";
import type { DurableJobRecord } from "@/platform/durable-jobs";
import { answerAtomicStore, answerDurableJobs, type AtomicStore } from "@tests/helpers/atomic-ipc";
import { BOOK_TEXT_COMMANDS, createBookTextIpc, type BookTextIpc } from "@tests/helpers/book-text-ipc";
import { withDom } from "@tests/helpers/foliate-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { buildPluginContext } from "./plugin-context";

let native: NativeShell;
let store: AtomicStore;
let saved: ReturnType<typeof answerDurableJobs>;
let text: BookTextIpc;
let stops: Array<() => Promise<unknown>>;
let silent: Array<{ mockRestore(): void }>;

beforeEach(async () => {
  native = installNativeShell()
    .answer("local_device_get", { deviceId: "device-test", lastHlcWallMs: null, lastHlcCounter: null })
    .answer("library_load", [])
    .answer("set_kv", null)
    .answer("delete_kv", null);
  store = answerAtomicStore(native);
  saved = answerDurableJobs(native);
  text = createBookTextIpc();
  for (const command of BOOK_TEXT_COMMANDS)
    native.answer(command, (args: Record<string, unknown>) => text(command, args));
  store.addBook("book", { title: "Old title" });
  store.addBook("other");
  await seedLocalKV({});
  stops = [];
  silent = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})];
});

afterEach(async () => {
  for (const stop of stops.reverse()) await stop();
  for (const spy of silent) spy.mockRestore();
  native.restore();
});

function plugin(grants: { permissions?: string[]; books?: PluginBookAccess; id?: string } = {}) {
  const runtime = buildPluginContext(
    {
      id: grants.id ?? "editor",
      name: "Editor",
      version: "1",
      schemaVersion: 1,
      requires: {},
      permissions: (grants.permissions ?? ["library:write"]) as never,
    },
    "1",
    [],
    grants.books ?? { mode: "all" },
  );
  runtime.lifecycle.promote();
  const stop = async () => {
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
  };
  stops.push(stop);
  return { context: runtime.context, jobs: runtime.context.services.jobs, stop };
}
type Jobs = ReturnType<typeof plugin>["jobs"];

const retitle = (title: string, bookId = "book"): AtomicOperation => ({
  kind: "book.metadata",
  bookId,
  patch: { title },
});
const write = (id: string, ...operations: AtomicOperation[]): DurableJobStep => ({
  id,
  kind: "transaction",
  operations,
});
const plan = (...steps: DurableJobStep[]): DurableJobPlan => ({ title: "Tidy up", steps });

const ENDED = ["completed", "cancelled", "failed", "paused", "needs-attention"];
/** The job once it has come to rest, as the plugin reads it. */
async function rested(jobs: Jobs, id: string): Promise<DurableJobSnapshot> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const now = await jobs.get(id);
    if (ENDED.includes(now.status)) return now;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`job did not rest: ${JSON.stringify(await jobs.get(id))}`);
}
/** Runs `work` once, when a checkpoint first satisfies `when`. */
function atCheckpoint(when: (state: DurableJobRecord["state"]) => boolean, work: () => void | Promise<void>) {
  saved.controls.checkpointing = async (state) => {
    if (!when(state)) return;
    saved.controls.checkpointing = undefined;
    await work();
  };
}
const refusal = (call: () => Promise<unknown>) =>
  (async () => call())().then(
    () => null,
    (error: unknown) => error,
  );

/** A book whose content a feed plugin provides, as `text.prepare` extracts it. */
const words = "This chapter has enough prose in it to be extracted, kept and searched as a chapter of its own.";
async function virtualBook(id: string, load: () => Promise<string> = async () => words) {
  store.addBook(id, { format: "virtual", fileLocal: false });
  const feed = plugin({ id: "feeds", permissions: ["library:write"] });
  feed.context.contributions.contentProviders.register({
    id: "feed",
    load: async () => ({ sections: [{ id: "one", title: "One", html: `<p>${await load()}</p>` }] }),
  });
  bindVirtualBook(id, { pluginId: "feeds", providerId: "feed", key: id });
  stops.push(async () => unbindVirtualBook(id));
  return feed;
}
const prepare = (bookId: string, options?: { rebuild?: boolean }): DurableJobStep => ({
  id: "text",
  kind: "library.text.prepare",
  bookId,
  ...(options ? { options } : {}),
});

// ─── Transactions ─────────────────────────────────────────────────────────

test("a plan writes its steps in order, each once, and keeps a receipt for each", async () => {
  const { jobs } = plugin();
  const started = await jobs.start(plan(write("first", retitle("One")), write("second", retitle("Two"))));
  expect(started).toMatchObject({
    title: "Tidy up",
    status: "queued",
    totalSteps: 2,
    completedSteps: 0,
    activeStep: { id: "first", kind: "transaction" },
    errorCode: null,
  });
  expect(await rested(jobs, started.id)).toMatchObject({
    status: "completed",
    completedSteps: 2,
    activeStep: null,
    errorCode: null,
  });
  expect(store.commits.map((commit) => commit.events[0]!.payload)).toMatchObject([{ title: "One" }, { title: "Two" }]);
  expect(store.commits.map((commit) => commit.journal.owner)).toEqual(["plugin:editor", "plugin:editor"]);
  const { results } = saved.job(started.id).state;
  expect(results.map((result) => result.stepId)).toEqual(["first", "second"]);
  expect(results.map((result) => (result.receipt as { id: string }).id)).toEqual(store.receiptIds());
  expect(store.books.get("book")!.title).toBe("Two");
});

test("the write is saved before it is sent, under the identity it is sent with", async () => {
  const { jobs } = plugin();
  let savedFirst: DurableJobRecord["state"] | undefined;
  let id = "";
  store.controls.arriving = () => void (savedFirst = structuredClone(saved.job(id).state));
  id = (await jobs.start(plan(write("only", retitle("New"))))).id;
  await rested(jobs, id);
  expect(savedFirst).toMatchObject({ status: "running", attempt: { stepIndex: 0, phase: "dispatching" } });
  expect(store.commits[0]!.journal.id).toBe(savedFirst!.attempt!.dispatchId);
});

test("a write whose reply was lost needs attention, and resuming finds its receipt instead of writing again", async () => {
  const { jobs } = plugin();
  store.controls.loseReply = true;
  const { id } = await jobs.start(plan(write("first", retitle("One")), write("second", retitle("Two"))));
  expect(await rested(jobs, id)).toMatchObject({ status: "needs-attention", completedSteps: 0 });
  expect(saved.job(id).state.attempt).toMatchObject({ phase: "unknown" });
  expect(store.commits).toHaveLength(1);
  expect(store.books.get("book")!.title).toBe("One");

  expect((await jobs.control(id, "resume")).status).toBe("queued");
  expect(await rested(jobs, id)).toMatchObject({ status: "completed", completedSteps: 2 });
  expect(store.commits).toHaveLength(2);
  expect(store.books.get("book")!.title).toBe("Two");
});

test("a write a restart interrupted is sent again as it was saved, and lands once", async () => {
  const first = plugin();
  let interrupted: DurableJobRecord | undefined;
  const { id } = await first.jobs.start(plan(write("only", retitle("New"))));
  atCheckpoint(
    (state) => state.nextStep === 1,
    () => void (interrupted = structuredClone(saved.job(id))),
  );
  await rested(first.jobs, id);
  await first.stop();
  expect(interrupted!.state).toMatchObject({ status: "running", attempt: { phase: "dispatching" } });

  // The app went away after the write and before its result was saved.
  saved.jobs.set(id, interrupted!);
  const later = plugin();
  expect(await rested(later.jobs, id)).toMatchObject({ status: "completed", completedSteps: 1 });
  expect(store.commits).toHaveLength(1);
  await later.stop();

  // It went away before the write: nothing answers for it, so the saved one goes out.
  store.addBook("third");
  const third = plugin();
  let unsent: DurableJobRecord | undefined;
  const next = await third.jobs.start(plan(write("only", retitle("Third", "third"))));
  atCheckpoint(
    (state) => state.attempt?.phase === "dispatching",
    () => {
      unsent = structuredClone(saved.job(next.id));
      throw { code: "db/locked", message: "the app quit here" };
    },
  );
  const parked = await rested(third.jobs, next.id);
  expect(parked).toMatchObject({ status: "needs-attention", errorCode: "db/locked" });
  await third.stop();
  expect(store.commits).toHaveLength(1);
  const prepared = unsent!.state.attempt!;
  expect(prepared.phase).toBe("prepared");
  saved.jobs.set(next.id, { ...unsent!, state: { ...unsent!.state, attempt: { ...prepared, phase: "dispatching" } } });
  const fourth = plugin();
  expect(await rested(fourth.jobs, next.id)).toMatchObject({ status: "completed" });
  expect(store.commits).toHaveLength(2);
  expect(store.commits[1]!.journal.id).toBe(prepared.dispatchId);
  expect(store.books.get("third")!.title).toBe("Third");
});

test("a saved write whose event stamps were taken meanwhile still lands, once, under the saved identity", async () => {
  const { jobs } = plugin();
  store.controls.stampsTaken = 1;
  const { id } = await jobs.start(plan(write("only", retitle("New"))));
  expect(await rested(jobs, id)).toMatchObject({ status: "completed" });
  expect(new Set(store.commits.map((commit) => commit.journal.id)).size).toBe(1);
  expect(store.receiptIds()).toHaveLength(1);
});

test("a step that cannot be prepared fails with its reason, and later steps do not run", async () => {
  const { jobs } = plugin();
  const { id } = await jobs.start(plan(write("gone", retitle("New", "missing")), write("next", retitle("Two"))));
  const failed = await rested(jobs, id);
  expect(failed).toMatchObject({ status: "failed", completedSteps: 0, activeStep: { id: "gone" } });
  expect(failed.errorCode).toBe("reader/book-not-found");
  expect(store.commits).toEqual([]);

  // Once the book is there, resuming goes on from the step that failed.
  store.addBook("missing");
  await jobs.control(id, "resume");
  expect(await rested(jobs, id)).toMatchObject({ status: "completed", completedSteps: 2, errorCode: null });
});

test("a write refused because its book changed can be cancelled, or resumed against the book as it is now", async () => {
  const { jobs } = plugin();
  const refuseOnce = () => {
    store.controls.arriving = () => {
      store.controls.arriving = undefined;
      store.touchBook("book");
    };
  };
  refuseOnce();
  const dropped = await jobs.start(plan(write("only", retitle("Dropped"))));
  expect(await rested(jobs, dropped.id)).toMatchObject({
    status: "needs-attention",
    errorCode: "transaction/conflict",
  });
  // The store said no: nothing was written, so there is nothing left to find out.
  expect((await jobs.control(dropped.id, "cancel")).status).toBe("cancelled");

  refuseOnce();
  const retried = await jobs.start(plan(write("only", retitle("Retried"))));
  expect(await rested(jobs, retried.id)).toMatchObject({ status: "needs-attention" });
  await jobs.control(retried.id, "resume");
  expect(await rested(jobs, retried.id)).toMatchObject({ status: "completed", errorCode: null });
  expect(store.books.get("book")!.title).toBe("Retried");
  expect(store.receiptIds()).toHaveLength(1);
});

test("resuming a write that may be on its way sends the saved one again, not a new one", async () => {
  const { jobs } = plugin();
  store.controls.arriving = () => {
    store.controls.arriving = undefined;
    throw { code: "db/locked", message: "database is locked" };
  };
  const { id } = await jobs.start(plan(write("only", retitle("New"))));
  expect(await rested(jobs, id)).toMatchObject({ status: "needs-attention", errorCode: "db/locked" });
  await jobs.control(id, "resume");
  expect(await rested(jobs, id)).toMatchObject({ status: "completed" });
  expect(store.commits).toHaveLength(2);
  expect(store.commits[1]).toEqual(store.commits[0]!);
});

test("a cancelled job whose write turns out to have landed counts it, and goes no further", async () => {
  const { jobs } = plugin();
  store.controls.loseReply = true;
  const { id } = await jobs.start(plan(write("first", retitle("One")), write("second", retitle("Two"))));
  await rested(jobs, id);
  expect((await jobs.control(id, "cancel")).status).toBe("needs-attention");
  await jobs.control(id, "resume");
  expect(await rested(jobs, id)).toMatchObject({ status: "cancelled", completedSteps: 1 });
  expect(store.commits).toHaveLength(1);
});

test("a cancelled write whose outcome is unknown is never reported cancelled", async () => {
  const { jobs } = plugin();
  native.fail("atomic_receipt_get", "db/locked", "busy");
  store.controls.loseReply = true;
  const { id } = await jobs.start(plan(write("first", retitle("One")), write("second", retitle("Two"))));
  // The receipt cannot be read either, so the write may or may not have landed.
  expect(await rested(jobs, id)).toMatchObject({ status: "needs-attention", errorCode: "db/locked" });
  expect((await jobs.control(id, "cancel")).status).toBe("needs-attention");
  native.answer("atomic_receipt_get", () => null);
  await jobs.control(id, "resume");
  // Nothing answers for the write: it is not sent again for a job that was cancelled.
  expect(await rested(jobs, id)).toMatchObject({ status: "needs-attention", errorCode: "jobs/outcome-unknown" });
  expect(store.commits.length).toBeLessThanOrEqual(1);
});

test("a checkpoint that is not this step's own is refused, and nothing is sent", async () => {
  const step = write("only", retitle("New"));
  const attempts: Array<[string, unknown]> = [
    ["no-data", null],
    ["other-kind", { kind: "library.text.prepare", bookId: "book" }],
    ["no-plan", { kind: "transaction" }],
    ["other-id", { kind: "transaction", frozen: { plan: { journal: { id: "another" } }, events: [] } }],
  ];
  for (const [id, data] of attempts)
    saved.leave("plugin:editor", id, plan(step), {
      attempt: { stepIndex: 0, dispatchId: id, phase: "dispatching", data },
    });
  const { jobs } = plugin();
  for (const [id] of attempts)
    expect(await rested(jobs, id)).toMatchObject({ status: "needs-attention", errorCode: "jobs/invalid-plan" });
  expect(store.commits).toEqual([]);
});

test("a checkpoint prepared for another owner is refused", async () => {
  const first = plugin({ id: "first" });
  const { id } = await first.jobs.start(plan(write("only", retitle("New"))));
  let record: DurableJobRecord | undefined;
  atCheckpoint(
    (state) => state.attempt?.phase === "dispatching",
    () => {
      record = structuredClone(saved.job(id));
      throw { code: "db/locked", message: "the app quit here" };
    },
  );
  await rested(first.jobs, id);
  await first.stop();
  saved.jobs.set(id, { ...record!, owner: "plugin:second" });
  const second = plugin({ id: "second" });
  expect(await rested(second.jobs, id)).toMatchObject({ errorCode: "plugin/permission-denied" });
  expect(store.commits).toEqual([]);
});

// ─── Control and access ───────────────────────────────────────────────────

test("pausing between steps stops there; resuming finishes the rest", async () => {
  const { jobs } = plugin();
  let pausing: Promise<DurableJobSnapshot> | undefined;
  store.controls.arriving = () => {
    store.controls.arriving = undefined;
    pausing = jobs.control([...saved.jobs.keys()][0]!, "pause");
  };
  const { id } = await jobs.start(plan(write("first", retitle("One")), write("second", retitle("Two"))));
  await rested(jobs, id);
  // The write under way finished and is kept; the next one was not begun.
  expect(await pausing).toMatchObject({ status: "paused", completedSteps: 1, activeStep: { id: "second" } });
  expect(store.commits).toHaveLength(1);
  await jobs.control(id, "resume");
  expect(await rested(jobs, id)).toMatchObject({ status: "completed", completedSteps: 2 });
  expect(store.books.get("book")!.title).toBe("Two");
});

test("a cancelled job stays cancelled: no control revives it", async () => {
  const { jobs } = plugin();
  saved.leave("plugin:editor", "old", plan(write("only", retitle("New"))), { status: "paused" });
  expect((await jobs.control("old", "cancel")).status).toBe("cancelled");
  expect((await jobs.control("old", "resume")).status).toBe("cancelled");
  expect((await jobs.control("old", "pause")).status).toBe("cancelled");
  expect(store.commits).toEqual([]);
  expect(await refusal(() => jobs.control("old", "restart" as never))).toMatchObject({ code: "jobs/invalid-plan" });
});

test("only the plugin's own jobs are found, and a page is 1 to 50 from an offset of at most 256", async () => {
  for (const id of ["a", "b", "c"])
    saved.leave("plugin:editor", id, plan(write("s", retitle(id))), { status: "paused" });
  saved.leave("plugin:other", "theirs", plan(write("s", retitle("x"))), { status: "paused" });
  const { jobs } = plugin();
  expect(await refusal(() => jobs.get("theirs"))).toMatchObject({ code: "jobs/not-found" });
  const page = await jobs.list({ limit: 2 });
  expect(page.jobs.map((job) => job.id)).toEqual(["a", "b"]);
  expect(page.nextOffset).toBe(2);
  expect(await jobs.list({ offset: 2, limit: 2 })).toMatchObject({ jobs: [{ id: "c" }], nextOffset: null });
  expect((await jobs.list({ offset: 256, limit: 50 })).jobs).toEqual([]);
  expect((await jobs.list({ limit: 1 })).jobs).toHaveLength(1);
  for (const query of [{ offset: 257 }, { offset: -1 }, { offset: 0.5 }, { limit: 0 }, { limit: 51 }, { limit: 1.5 }])
    expect(await refusal(() => jobs.list(query))).toMatchObject({ code: "jobs/invalid-plan" });
});

test("a plan is refused whole when any step is outside the plugin's grants, and nothing is saved", async () => {
  const start = async (grants: Parameters<typeof plugin>[0], ...steps: DurableJobStep[]) => {
    const owner = plugin(grants);
    const error = await refusal(() => owner.jobs.start(plan(...steps)));
    await owner.stop();
    return (error as { code?: string } | null)?.code ?? null;
  };
  const graph: DurableJobStep = { id: "graph", kind: "book.graph", bookId: "book", mode: "catch-up" };
  const allowed = write("ok", retitle("Fine"));
  expect(await start({ permissions: ["library:read"] }, allowed)).toBe("plugin/permission-denied");
  expect(await start({ permissions: ["memory:write"] }, prepare("book"))).toBe("plugin/permission-denied");
  // The graph needs both the memory it writes and the model it asks.
  expect(await start({ permissions: ["memory:write"] }, graph)).toBe("plugin/permission-denied");
  expect(await start({ permissions: ["service:llm"] }, graph)).toBe("plugin/permission-denied");
  expect(await start({ permissions: ["memory:read", "service:llm"] }, graph)).toBe("plugin/permission-denied");
  expect(await start({ permissions: ["library:write", "service:llm"] }, graph)).toBe("plugin/permission-denied");
  const one: PluginBookAccess = { mode: "book", bookId: "book" };
  expect(await start({ books: one }, prepare("other"))).toBe("plugin/object-access-denied");
  expect(await start({ books: one }, allowed, write("theirs", retitle("No", "other")))).toBe(
    "plugin/object-access-denied",
  );
  expect(saved.jobs.size).toBe(0);
  expect(store.commits).toEqual([]);

  // Reading rights are enough for the text; either library grant gives them.
  expect(await start({ permissions: ["library:read"] }, prepare("book"))).toBeNull();
  expect(await start({ permissions: ["library:write"], books: one }, prepare("book"))).toBeNull();
});

test("a plugin whose access was narrowed sees and resumes only what it may still do", async () => {
  saved.leave("plugin:editor", "mine", plan(write("s", retitle("Mine"))), { status: "paused" });
  saved.leave("plugin:editor", "theirs", plan(write("s", retitle("No", "other"))), { status: "paused" });
  const { jobs } = plugin({ books: { mode: "book", bookId: "book" } });
  expect((await jobs.list()).jobs.map((job) => job.id)).toEqual(["mine"]);
  for (const call of [() => jobs.get("theirs"), () => jobs.control("theirs", "resume")])
    expect(await refusal(call)).toMatchObject({ code: "plugin/object-access-denied" });
  expect(store.commits).toEqual([]);
});

test("a cancelled call saves nothing, and a stopped plugin answers no more", async () => {
  const { jobs, stop } = plugin();
  const abort = new AbortController();
  abort.abort();
  const step = write("only", retitle("New"));
  expect(await refusal(() => jobs.start(plan(step), { signal: abort.signal }))).toMatchObject({ name: "AbortError" });
  expect(saved.jobs.size).toBe(0);
  await stop();
  expect(await refusal(() => jobs.start(plan(step)))).toMatchObject({ code: "plugin/cancelled" });
  expect(saved.jobs.size).toBe(0);
});

test("stopping the plugin parks the job it was running, and the next activation leaves it to the reader", async () => {
  const { jobs, stop } = plugin();
  let stopping: Promise<unknown> | undefined;
  store.controls.arriving = () => {
    store.controls.arriving = undefined;
    stopping = stop();
  };
  const { id } = await jobs.start(plan(write("first", retitle("One")), write("second", retitle("Two"))));
  while (!stopping) await new Promise((resolve) => setTimeout(resolve, 1));
  await stopping;
  expect(saved.job(id).state).toMatchObject({ status: "paused", nextStep: 1 });
  const later = plugin();
  expect((await later.jobs.get(id)).status).toBe("paused");
  await later.jobs.control(id, "resume");
  expect(await rested(later.jobs, id)).toMatchObject({ status: "completed" });
});

// ─── Text preparation ─────────────────────────────────────────────────────

test("preparing a book's text completes with the task it ran", () =>
  withDom(async () => {
    await virtualBook("feed-1");
    const { jobs } = plugin();
    const { id } = await jobs.start(plan(prepare("feed-1")));
    expect(await rested(jobs, id)).toMatchObject({ status: "completed", completedSteps: 1 });
    const [result] = saved.job(id).state.results;
    expect(result).toMatchObject({
      stepId: "text",
      receipt: { bookId: "feed-1", mode: "prepare", status: "completed", textState: { status: "ready" } },
    });
    expect(text.store.books.has("feed-1")).toBe(true);
  }));

test("text that cannot be extracted needs attention with its reason; resuming tries again", () =>
  withDom(async () => {
    let broken = true;
    await virtualBook("feed-2", async () => {
      if (broken) throw new Error("feed is down");
      return words;
    });
    const { jobs } = plugin();
    const { id } = await jobs.start(plan(prepare("feed-2")));
    const stuck = await rested(jobs, id);
    expect(stuck).toMatchObject({ status: "needs-attention", completedSteps: 0 });
    expect(stuck.errorCode).toBeTruthy();
    expect(saved.job(id).state.attempt).toMatchObject({ phase: "settled", data: { terminal: { status: "failed" } } });
    broken = false;
    await jobs.control(id, "resume");
    expect(await rested(jobs, id)).toMatchObject({ status: "completed", errorCode: null });
  }));

test("cancelling while the text is being extracted ends the extraction and the job", () =>
  withDom(async () => {
    let release!: (text: string) => void;
    let loading = 0;
    await virtualBook("feed-3", () => {
      loading += 1;
      return new Promise((resolve) => (release = resolve));
    });
    const { jobs } = plugin();
    const { id } = await jobs.start(plan(prepare("feed-3"), write("after", retitle("Never"))));
    while (!loading) await new Promise((resolve) => setTimeout(resolve, 1));
    const cancelling = jobs.control(id, "cancel");
    release(words);
    expect(await cancelling).toMatchObject({ status: "cancelled", completedSteps: 0 });
    expect(saved.job(id).state.attempt).toMatchObject({ data: { terminal: { status: "cancelled" } } });
    expect(store.commits).toEqual([]);
  }));

test("text prepared for the open book stops when the reader leaves that book", () =>
  withDom(async () => {
    let release!: (text: string) => void;
    let loading = 0;
    await virtualBook("feed-6", () => {
      loading += 1;
      return new Promise((resolve) => (release = resolve));
    });
    readingRuntime.begin("feed-6");
    stops.push(async () => readingRuntime.closed());
    const { jobs } = plugin({ books: { mode: "current" } });
    const { id } = await jobs.start(plan(prepare("feed-6")));
    while (!loading) await new Promise((resolve) => setTimeout(resolve, 1));
    readingRuntime.begin("book");
    release(words);
    while (saved.job(id).state.status === "running") await new Promise((resolve) => setTimeout(resolve, 1));
    expect(saved.job(id).state).toMatchObject({ status: "needs-attention", nextStep: 0 });
    expect(await refusal(() => jobs.get(id))).toMatchObject({ code: "plugin/object-access-denied" });

    // Back at the book, the reader can have it finished.
    readingRuntime.begin("feed-6");
    await jobs.control(id, "resume");
    while (loading < 2) await new Promise((resolve) => setTimeout(resolve, 1));
    release(words);
    expect(await rested(jobs, id)).toMatchObject({ status: "completed" });
  }));

/** What a run that the app's exit cut short left behind. */
const interruptedText = (id: string, bookId: string, data: Record<string, unknown> = {}, options = {}) =>
  saved.leave("plugin:editor", id, plan(prepare(bookId, options)), {
    attempt: {
      stepIndex: 0,
      dispatchId: "d",
      phase: "dispatching",
      data: { kind: "library.text.prepare", bookId, ...data },
    },
  });

test("after a restart, text already prepared completes the step without another extraction", () =>
  withDom(async () => {
    let loads = 0;
    await virtualBook("feed-4", async () => {
      loads += 1;
      return words;
    });
    const first = plugin();
    const done = await first.jobs.start(plan(prepare("feed-4")));
    await rested(first.jobs, done.id);
    const { receipt } = saved.job(done.id).state.results[0]! as { receipt: { taskId: string } };
    await first.stop();
    const before = loads;

    // The task's own history answers for it, whatever the job had saved.
    interruptedText("by-history", "feed-4", { taskId: receipt.taskId }, { rebuild: true });
    // Without a task on record, the prepared text itself does.
    interruptedText("by-text", "feed-4");
    // What the job had saved as finished is finished.
    interruptedText("by-result", "feed-4", { terminal: receipt });
    const { jobs } = plugin();
    for (const id of ["by-history", "by-text", "by-result"])
      expect(await rested(jobs, id)).toMatchObject({ status: "completed" });
    expect(saved.job("by-history").state.results[0]!.receipt).toMatchObject({ taskId: receipt.taskId });
    expect(saved.job("by-text").state.results[0]!.receipt).toMatchObject({ status: "ready" });
    expect(saved.job("by-result").state.results[0]!.receipt).toEqual(receipt);
    expect(loads).toBe(before);
  }));

test("after a restart, unprepared text is prepared, and an interrupted rebuild is left to the reader", () =>
  withDom(async () => {
    let loads = 0;
    await virtualBook("feed-5", async () => {
      loads += 1;
      return words;
    });
    interruptedText("rebuild", "feed-5", { taskId: "unknown-task" }, { rebuild: true });
    interruptedText("prepare", "feed-5", { taskId: "unknown-task" });
    const { jobs } = plugin();
    expect(await rested(jobs, "rebuild")).toMatchObject({
      status: "needs-attention",
      errorCode: "jobs/outcome-unknown",
    });
    expect(await rested(jobs, "prepare")).toMatchObject({ status: "completed" });
    expect(loads).toBeGreaterThan(0);
  }));

test("a pause, or a book closed, while a restarted step looks for its outcome does not count as finished", () =>
  withDom(async () => {
    await virtualBook("feed-7");
    readingRuntime.begin("feed-7");
    stops.push(async () => readingRuntime.closed());
    const first = plugin();
    const done = await first.jobs.start(plan(prepare("feed-7")));
    await rested(first.jobs, done.id);
    await first.stop();

    /** Runs `work` while the step reads whether the text is there. */
    const whileLooking = (work: () => void | Promise<void>) =>
      native.answer("book_text_state", async (args: Record<string, unknown>) => {
        native.answer("book_text_state", (again: Record<string, unknown>) => text("book_text_state", again));
        await work();
        return text("book_text_state", args);
      });
    interruptedText("paused", "feed-7");
    const second = plugin();
    let pausing: Promise<DurableJobSnapshot> | undefined;
    whileLooking(async () => {
      pausing = second.jobs.control("paused", "pause");
      while (!saved.job("paused").state.requestedAction) await new Promise((resolve) => setTimeout(resolve, 1));
    });
    expect(await rested(second.jobs, "paused")).toMatchObject({ status: "needs-attention", completedSteps: 0 });
    await pausing;
    await second.stop();

    interruptedText("closed", "feed-7");
    whileLooking(() => void readingRuntime.begin("book"));
    plugin({ books: { mode: "current" } });
    while (saved.job("closed").state.status === "running") await new Promise((resolve) => setTimeout(resolve, 1));
    expect(saved.job("closed").state).toMatchObject({ status: "needs-attention", nextStep: 0 });
  }));

test("a text checkpoint for another book or step is refused", async () => {
  interruptedText("other-book", "book", { bookId: "other" });
  interruptedText("other-step", "book", { kind: "book.graph" });
  const { jobs } = plugin();
  for (const id of ["other-book", "other-step"])
    expect(await rested(jobs, id)).toMatchObject({ status: "needs-attention", errorCode: "jobs/invalid-plan" });
  expect(native.callsTo("book_text_begin")).toEqual([]);
});
