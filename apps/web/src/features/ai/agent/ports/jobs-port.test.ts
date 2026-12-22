/**
 * The agent's saved jobs as its tools and the app's start and exit use them:
 * one runner per conversation, within what that conversation may change. The
 * store answers over IPC (`atomic-ipc.ts`).
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { DurableJobPlan, DurableJobSnapshot, DurableJobStep } from "@read-aware/core";
import type { ThreadScope } from "@read-aware/agent";
import { answerAtomicStore, answerDurableJobs, type AtomicStore } from "@tests/helpers/atomic-ipc";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { agentJobs, recoverAgentJobs, stopAgentJobs } from "./jobs-port";

let native: NativeShell;
let store: AtomicStore;
let saved: ReturnType<typeof answerDurableJobs>;
let silent: Array<{ mockRestore(): void }>;

const shelf: ThreadScope = { kind: "global", threadId: "shelf" };
const book: ThreadScope = { kind: "book", bookId: "book" };
const retitle = (title: string, bookId = "book"): DurableJobStep => ({
  id: title,
  kind: "transaction",
  operations: [{ kind: "book.metadata", bookId, patch: { title } }],
});
const plan = (...steps: DurableJobStep[]): DurableJobPlan => ({ title: "Tidy up", steps });
const outside = { code: "plugin/object-access-denied" };

beforeEach(async () => {
  native = installNativeShell().answer("local_device_get", {
    deviceId: "device-test",
    lastHlcWallMs: null,
    lastHlcCounter: null,
  });
  store = answerAtomicStore(native);
  saved = answerDurableJobs(native);
  store.addBook("book", { title: "Old" });
  store.addBook("other", { title: "Other" });
  await seedLocalKV({});
  silent = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})];
});
afterEach(async () => {
  // The runners are the app's, not the test's: they end with it, as at exit.
  await stopAgentJobs();
  for (const spy of silent) spy.mockRestore();
  native.restore();
});

const ENDED = ["completed", "cancelled", "failed", "paused", "needs-attention"];
async function rested(id: string): Promise<DurableJobSnapshot["status"]> {
  const deadline = Date.now() + 2000;
  while (!ENDED.includes(saved.job(id).state.status)) {
    if (Date.now() > deadline) throw new Error(`job did not rest: ${JSON.stringify(saved.job(id).state)}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return saved.job(id).state.status;
}

test("a conversation's plan runs in its name, and only that conversation finds it", async () => {
  const jobs = agentJobs(shelf);
  const steps = plan(retitle("One"), retitle("Two", "other"));
  const { id } = await jobs.start(steps);
  expect(await rested(id)).toBe("completed");
  expect(saved.job(id).owner).toBe("agent:global:shelf");
  expect(store.commits.map((commit) => commit.journal.owner)).toEqual(["agent:global:shelf", "agent:global:shelf"]);
  expect(store.books.get("other")!.title).toBe("Two");
  expect(await jobs.inspectPlan(id)).toEqual(steps);
  expect((await jobs.list()).jobs.map((job) => job.id)).toEqual([id]);

  const elsewhere = agentJobs({ kind: "global", threadId: "elsewhere" });
  expect((await elsewhere.list()).jobs).toEqual([]);
  for (const call of [() => elsewhere.get(id), () => elsewhere.inspectPlan(id), () => elsewhere.control(id, "resume")])
    await expect(call()).rejects.toMatchObject({ code: "jobs/not-found" });
});

test("a book's conversation saves plans for that book only", async () => {
  const jobs = agentJobs(book);
  for (const step of [
    retitle("No", "other"),
    { id: "text", kind: "library.text.prepare", bookId: "other" },
    { id: "graph", kind: "book.graph", bookId: "other", mode: "catch-up" },
  ] as DurableJobStep[])
    await expect(jobs.start(plan(retitle("Fine"), step))).rejects.toMatchObject(outside);
  expect(saved.jobs.size).toBe(0);

  const { id } = await jobs.start(plan(retitle("Fine")));
  expect(await rested(id)).toBe("completed");
  expect(saved.job(id).owner).toBe("agent:book:book");

  // One left under its name for another book is neither shown nor continued.
  saved.leave("agent:book:book", "theirs", plan(retitle("No", "other")), { status: "paused" });
  expect((await jobs.list()).jobs.map((job) => job.id)).toEqual([id]);
  await expect(jobs.control("theirs", "resume")).rejects.toMatchObject(outside);
});

test("an aborted start saves nothing", async () => {
  await expect(agentJobs(shelf).start(plan(retitle("No")), AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(saved.jobs.size).toBe(0);
});

test("starting the app takes up what every conversation had under way, and leaves what was paused", async () => {
  native.answer("durable_agent_job_owners", [
    "agent:book:book",
    "agent:global:shelf",
    "agent:global:a:b",
    // Owners no conversation can have.
    "agent:book:",
    "agent:global:",
    "agent:other:thing",
  ]);
  const queued = { status: "queued" as const };
  saved.leave("agent:book:book", "in-book", plan(retitle("In the book")), queued);
  saved.leave("agent:global:shelf", "on-shelf", plan(retitle("On the shelf", "other")), queued);
  saved.leave("agent:global:shelf", "parked", plan(retitle("Parked", "other")), { status: "paused" });
  store.addBook("third");
  saved.leave("agent:global:a:b", "colon", plan(retitle("Third", "third")), queued);
  await recoverAgentJobs();
  for (const id of ["in-book", "on-shelf", "colon"]) expect(await rested(id)).toBe("completed");
  expect(["book", "other", "third"].map((id) => store.books.get(id)!.title)).toEqual([
    "In the book",
    "On the shelf",
    "Third",
  ]);
  expect(saved.job("parked").state.status).toBe("paused");
  const listed = (native.callsTo("durable_job_list") as Array<{ owner: string }>).map((call) => call.owner);
  expect([...new Set(listed)].sort()).toEqual(["agent:book:book", "agent:global:a:b", "agent:global:shelf"]);
});

test("exit parks running jobs, starts none, and the next start finds them as they were left", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let arrived = false;
  store.controls.arriving = () => {
    store.controls.arriving = undefined;
    arrived = true;
    return held;
  };
  const jobs = agentJobs(shelf);
  const { id } = await jobs.start(plan(retitle("One"), retitle("Two")));
  while (!arrived) await new Promise((resolve) => setTimeout(resolve, 1));
  const stopping = stopAgentJobs();
  // While the app is leaving, no conversation starts more work.
  for (const late of [jobs, agentJobs(book)])
    await expect((async () => late.start(plan(retitle("Late"))))()).rejects.toMatchObject({ code: "jobs/unavailable" });
  release();
  await stopping;
  // The write under way was waited for and is kept; the next was not begun.
  expect(saved.job(id).state).toMatchObject({ status: "paused", nextStep: 1 });
  expect(store.commits).toHaveLength(1);

  await jobs.control(id, "resume");
  expect(await rested(id)).toBe("completed");
  expect(store.books.get("book")!.title).toBe("Two");
});

test("owners that arrive after the app began to leave start nothing", async () => {
  let answer!: (owners: string[]) => void;
  native.answer("durable_agent_job_owners", () => new Promise((resolve) => (answer = resolve)));
  saved.leave("agent:global:shelf", "late", plan(retitle("Late")), { status: "queued" });
  const recovering = recoverAgentJobs();
  while (!answer) await new Promise((resolve) => setTimeout(resolve, 1));
  await stopAgentJobs();
  answer(["agent:global:shelf"]);
  await recovering;
  expect(native.callsTo("durable_job_list")).toEqual([]);
  expect(saved.job("late").state.status).toBe("queued");
});

test("past 256 conversations an idle one makes room, while a busy one is kept", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  store.controls.arriving = () => {
    store.controls.arriving = undefined;
    return held;
  };
  const jobs = agentJobs(shelf);
  const { id } = await jobs.start(plan(retitle("One"), retitle("Two")));
  while (!store.commits.length) await new Promise((resolve) => setTimeout(resolve, 1));
  /** Uses a conversation's jobs, and says how often its runner has been started. */
  const use = async (n: number) => {
    await agentJobs({ kind: "global", threadId: `t${n}` }).list();
    const calls = native.callsTo("durable_job_list") as Array<{ owner: string; limit: number }>;
    return calls.filter((call) => call.owner === `agent:global:t${n}` && call.limit === 50).length;
  };
  // With the busy one, 256: every runner is kept.
  for (let n = 0; n < 255; n++) await use(n);
  expect(await use(0)).toBe(1);
  // One more: the idle one used longest ago is let go, and starts again when it is used.
  await use(255);
  expect(await use(1)).toBe(2);
  expect(await use(0)).toBe(1);
  release();
  // It was the one used longest ago, but it was at work: it finishes both steps.
  expect(await rested(id)).toBe("completed");
});
