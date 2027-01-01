/**
 * The Agent's saved tasks building a book's graph: the saved plan, the graph task, the app's own agent runtime and the conditional
 * digest writes are the real ones. The store answers over IPC and the model
 * provider over the native HTTP client; a restart is a job record put back as
 * it was saved at that moment.
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { BookGraphTaskOptions, DurableJobSnapshot } from "@read-aware/core";
import { AI_CONFIG_KEY, saveAIConfig } from "@/features/ai/lib/ai-config";
import { bindVirtualBook, unbindVirtualBook } from "@/features/plugins/lib/virtual-books";
import { buildPluginContext } from "@/features/plugins/runtime/plugin-context";
import type { EventRowWire } from "@/platform/domain-events";
import { localKV } from "@/platform/local-store";
import { hydrateSecrets, setSecretAsync } from "@/platform/secret-store";
import { answerAtomicStore, answerDurableJobs, type AtomicStore } from "@tests/helpers/atomic-ipc";
import { BOOK_TEXT_COMMANDS, createBookTextIpc } from "@tests/helpers/book-text-ipc";
import { withDom } from "@tests/helpers/foliate-dom";
import { httpPluginRequest } from "@tests/helpers/http-plugin";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { installNativeShell, LostReply, type NativeCall, type NativeShell } from "@tests/helpers/native-shell";
import { agentJobs, stopAgentJobs } from "./jobs-port";

let native: NativeShell;
let store: AtomicStore;
let saved: ReturnType<typeof answerDurableJobs>;
let digests: ReturnType<typeof answerDigests>;
let model: ReturnType<typeof answerModel>;
let stops: Array<() => Promise<unknown>>;
let silent: Array<{ mockRestore(): void }>;

/**
 * Chapter digests as the store keeps them: one revision per chapter that every
 * accepted event moves on, and the events it took (`crates/store`
 * `book_digest.rs`).
 */
function answerDigests(shell: NativeShell) {
  const taken: EventRowWire[] = [];
  const sent: EventRowWire[] = [];
  const revisions = new Map<string, number>();
  const controls = {
    /** Runs as a digest reaches the store; a throw refuses it. */
    arriving: undefined as undefined | ((chapter: number) => void | Promise<void>),
    /** The commit runs and its reply never arrives. */
    loseReply: false,
  };
  const key = (bookId: string, chapter: number) => `${bookId}/${chapter}`;
  const snapshot = (bookId: string, chapterIndex: number) => ({
    bookId,
    chapterIndex,
    flavor: "expository",
    contentVersion: null,
    revision: `bdg1:${(revisions.get(key(bookId, chapterIndex)) ?? 0).toString(16).padStart(64, "0")}`,
  });
  type Payload = { bookId: string; chapterIndex: number; summary: string; contentVersion: string };
  const payload = (event: EventRowWire) => event.payload as Payload & Record<string, unknown>;
  shell
    .answer("book_digest_inspect", ({ id, chapterIndex }: { id: string; chapterIndex: number }) =>
      snapshot(id, chapterIndex),
    )
    .answer("book_digest_receipt", ({ event }: { event: EventRowWire }) =>
      taken.some((known) => known.id === event.id && Bun.deepEquals(known.payload, event.payload)),
    )
    .answer(
      "book_digest_commit",
      async ({ event, expectedRevision }: { event: EventRowWire; expectedRevision: string }) => {
        const { bookId, chapterIndex } = payload(event);
        sent.push(structuredClone(event));
        await controls.arriving?.(chapterIndex);
        if (snapshot(bookId, chapterIndex).revision !== expectedRevision)
          throw { code: "memory/conflict", message: "Chapter digest changed during generation" };
        taken.push(structuredClone(event));
        revisions.set(key(bookId, chapterIndex), (revisions.get(key(bookId, chapterIndex)) ?? 0) + 1);
        if (controls.loseReply) {
          controls.loseReply = false;
          throw new LostReply("the window reloaded before the reply");
        }
        return snapshot(bookId, chapterIndex);
      },
    )
    .answer("chapter_digests_list", ({ bookId, contentVersion }: { bookId: string; contentVersion: string }) => {
      const latest = new Map<number, Record<string, unknown>>();
      for (const event of taken) {
        const digest = payload(event);
        if (digest.bookId !== bookId || digest.contentVersion !== contentVersion) continue;
        latest.set(digest.chapterIndex, {
          bookId,
          chapterIndex: digest.chapterIndex,
          chapterHref: digest.chapterHref ?? null,
          contentVersion,
          summary: digest.summary,
          charactersJson: JSON.stringify(digest.characters),
          relationsJson: JSON.stringify(digest.relations),
          digestVersion: digest.digestVersion,
          flavor: digest.flavor,
          updatedAt: "2026-12-01T10:00:00.000Z",
        });
      }
      return [...latest.values()];
    });
  return {
    controls,
    /** The chapters each accepted event wrote, in order. */
    chapters: () => taken.map((event) => payload(event).chapterIndex),
    /** The chapters of every event sent, accepted or not. */
    sent: () => sent.map((event) => payload(event).chapterIndex),
    /** Someone else digests the chapter: its revision moves on. */
    touch: (bookId: string, chapter: number) =>
      revisions.set(key(bookId, chapter), (revisions.get(key(bookId, chapter)) ?? 0) + 1),
  };
}

/** The provider's HTTP as the native client answers it: one streamed completion per request. */
function answerModel(shell: NativeShell) {
  /** The chapter each request asked about, in order. */
  const asked: number[] = [];
  const controls = {
    /** What the model says of a chapter; a string is sent as it is. */
    reply: (chapter: number): unknown => ({ summary: `About ${chapter}`, concepts: [{ name: "Idea" }], relations: [] }),
    /** Runs as a request arrives, before it is answered. */
    arriving: undefined as undefined | ((chapter: number) => void | Promise<void>),
  };
  const bodies = new Map<number, number[] | null>();
  let rid = 0;
  const requests = new Map<number, number>();
  shell
    .answer("plugin:http|fetch", (args: unknown, headers: NativeCall["headers"]) => {
      const body = new TextDecoder().decode(httpPluginRequest(args, headers).body);
      requests.set(++rid, Number(/Internal chapterIndex[^:]*: (\d+)/.exec(body)?.[1]));
      return rid;
    })
    .answer("plugin:http|fetch_send", async ({ rid: request }: { rid: number }) => {
      const chapter = requests.get(request)!;
      asked.push(chapter);
      await controls.arriving?.(chapter);
      const said = controls.reply(chapter);
      const chunk = {
        id: "completion",
        object: "chat.completion.chunk",
        model: "fixture",
        choices: [
          {
            index: 0,
            delta: { content: typeof said === "string" ? said : JSON.stringify(said) },
            finish_reason: "stop",
          },
        ],
      };
      const response = request + 1000;
      bodies.set(response, [...new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`)]);
      return {
        status: 200,
        statusText: "OK",
        url: "http://127.0.0.1/model/v1/chat/completions",
        headers: [["content-type", "text/event-stream"]],
        rid: response,
      };
    })
    // A chunk ends with 0; a lone 1 ends the body.
    .answer("plugin:http|fetch_read_body", ({ rid: response }: { rid: number }) => {
      const body = bodies.get(response);
      bodies.set(response, null);
      return body ? [...body, 0] : [1];
    })
    .answer("plugin:http|fetch_cancel", null)
    .answer("plugin:http|fetch_cancel_body", null);
  return { asked, controls };
}

beforeEach(async () => {
  silent = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})];
  native = installNativeShell()
    .answer("local_device_get", { deviceId: "device-test", lastHlcWallMs: null, lastHlcCounter: null })
    .answer("set_kv", null)
    .answer("delete_kv", null)
    .answer("secret_keys", [])
    .answer("secret_set", null)
    .answer("secret_delete", null)
    .answer("library_load", () => [...store.books.values()])
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
  store = answerAtomicStore(native);
  saved = answerDurableJobs(native);
  digests = answerDigests(native);
  model = answerModel(native);
  const text = createBookTextIpc();
  for (const command of BOOK_TEXT_COMMANDS)
    native.answer(command, (args: Record<string, unknown>) => text(command, args));
  await seedLocalKV({});
  await hydrateSecrets();
  saveAIConfig({ provider: "custom", customBaseUrl: "http://127.0.0.1/model/v1", apiKey: "fixture", model: "fixture" });
  stops = [];
});

afterEach(async () => {
  for (const stop of stops.reverse()) await stop();
  // Module state outlives the test: take the credential and configuration away again.
  await setSecretAsync("ai-api-key.custom", "");
  await localKV.removeItemAsync(AI_CONFIG_KEY);
  for (const spy of silent) spy.mockRestore();
  native.restore();
});

/** The Agent's tasks in one conversation, as a start of the app leaves them running. */
function grapher() {
  const jobs = agentJobs({ kind: "global", threadId: "grapher" });
  stops.push(stopAgentJobs);
  return { jobs, stop: stopAgentJobs };
}
type Jobs = ReturnType<typeof grapher>["jobs"];

/** A book of three chapters, each a section a feed plugin provides. */
const words = (chapter: number, edition = "first") =>
  `Chapter ${chapter} of the ${edition} edition has enough prose in it to be extracted, kept and digested on its own.`;
let edition = "first";
function feed() {
  const runtime = buildPluginContext(
    { id: "feeds", name: "Feeds", version: "1", schemaVersion: 1, requires: {}, permissions: ["library:write"] },
    "1",
    [],
  );
  runtime.lifecycle.promote();
  const stop = async () => {
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
  };
  stops.push(stop);
  runtime.context.contributions.contentProviders.register({
    id: "feed",
    load: async () => ({
      sections: [0, 1, 2].map((n) => ({ id: `s${n}`, title: `Part ${n}`, html: `<p>${words(n, edition)}</p>` })),
    }),
  });
  return { context: runtime.context, stop };
}
async function book(id: string) {
  edition = "first";
  store.addBook(id, { format: "virtual", fileLocal: false, narrativity: "expository", spoilerSensitive: false });
  const provider = feed();
  bindVirtualBook(id, { pluginId: "feeds", providerId: "feed", key: id });
  stops.push(async () => unbindVirtualBook(id));
  return provider;
}
/** Its text first, as the graph reads chapters that are already kept. */
const graph = (bookId: string, mode: "catch-up" | "rebuild" = "catch-up", options?: BookGraphTaskOptions) => ({
  title: "Map the book",
  steps: [
    { id: "text", kind: "library.text.prepare" as const, bookId },
    { id: "graph", kind: "book.graph" as const, bookId, mode, ...(options ? { options } : {}) },
  ],
});

const ENDED = ["completed", "cancelled", "failed", "paused", "needs-attention"];
async function rested(jobs: Jobs, id: string): Promise<DurableJobSnapshot> {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const now = await jobs.get(id);
    if (ENDED.includes(now.status)) return now;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`job did not rest: ${JSON.stringify(await jobs.get(id))}`);
}
type Checkpoint = {
  graph?: { contentVersion: string; targets: number[]; completed: number[]; writes: Record<string, unknown> };
  terminal?: { status: string };
};
const checkpoint = (id: string) => saved.job(id).state.attempt!.data as Checkpoint;

test("a plan prepares the text and digests every chapter once", () =>
  withDom(async () => {
    await book("whole");
    const { jobs } = grapher();
    const { id } = await jobs.start(graph("whole"));
    expect(await rested(jobs, id)).toMatchObject({ status: "completed", completedSteps: 2, errorCode: null });
    expect(inOrder(digests.chapters())).toEqual([0, 1, 2]);
    expect(saved.job(id).state.results[1]).toMatchObject({
      stepId: "graph",
      receipt: { bookId: "whole", status: "completed" },
    });
  }));

/**
 * The app exits: from the first checkpoint that satisfies `when` on, nothing
 * more is saved, so the stored job stays as it was the moment before.
 */
function exitAt(when: (data: Checkpoint) => boolean) {
  let gone = false;
  saved.controls.checkpointing = (state) => {
    gone ||= when((state.attempt?.data ?? {}) as Checkpoint);
    if (gone) throw { code: "jobs/conflict", message: "the app has exited" };
  };
}
/** Runs a job up to `exitAt`, then starts the app again: the feed registers anew. */
async function restartedAt(bookId: string, when: (data: Checkpoint) => boolean, mode?: "rebuild") {
  const provider = await book(bookId);
  const first = grapher();
  exitAt(when);
  const { id } = await first.jobs.start(graph(bookId, mode));
  await rested(first.jobs, id);
  await first.stop();
  await provider.stop();
  expect(saved.job(id).state).toMatchObject({ status: "running", nextStep: 1, attempt: { phase: "dispatching" } });
  saved.controls.checkpointing = undefined;
  return id;
}
const inOrder = (chapters: number[]) => chapters.toSorted((a, b) => a - b);
const count = (chapters: number[], chapter: number) => chapters.filter((one) => one === chapter).length;

test("a digest written just before the app exited is found by its receipt, not asked for or written again", () =>
  withDom(async () => {
    const id = await restartedAt("landed", (data) => !!data.graph?.completed.includes(0));
    expect(digests.chapters()).toContain(0);
    expect(checkpoint(id).graph).toMatchObject({ targets: [0, 1, 2], completed: [] });
    feed();
    const { jobs } = grapher();
    expect(await rested(jobs, id)).toMatchObject({ status: "completed", errorCode: null });
    expect(count(digests.sent(), 0)).toBe(1);
    expect(count(model.asked, 0)).toBe(1);
    expect(inOrder(digests.chapters())).toEqual([0, 1, 2]);
  }));

test("a digest saved but not written when the app exited is written as it was, without asking the model again", () =>
  withDom(async () => {
    digests.controls.arriving = (chapter) => {
      if (chapter === 1) throw { code: "db/locked", message: "database is locked" };
    };
    const id = await restartedAt("unsent", (data) => !!data.graph && !!data.terminal);
    const kept = checkpoint(id).graph!;
    expect(inOrder(kept.completed)).toEqual([0, 2]);
    expect(Object.keys(kept.writes)).toEqual(["1"]);
    digests.controls.arriving = undefined;
    model.controls.reply = () => ({ summary: "A different answer", concepts: [], relations: [] });
    feed();
    const { jobs } = grapher();
    expect(await rested(jobs, id)).toMatchObject({ status: "completed" });
    expect(inOrder(model.asked)).toEqual([0, 1, 2]);
    expect(inOrder(digests.chapters())).toEqual([0, 1, 2]);
    const sent = native.callsTo("book_digest_commit") as Array<{ event: { payload: { chapterIndex: number } } }>;
    const forOne = sent.map(({ event }) => event).filter((event) => event.payload.chapterIndex === 1);
    expect(forOne).toHaveLength(2);
    expect(forOne[1]).toEqual(forOne[0]!);
    expect(forOne[1]).toMatchObject({ payload: { summary: "About 1" } });
  }));

test("a run that can no longer save its progress stops asking the model", () =>
  withDom(async () => {
    await book("taken-over");
    const { jobs } = grapher();
    exitAt((data) => !!data.graph?.completed.length);
    const { id } = await jobs.start(graph("taken-over"));
    expect(await rested(jobs, id)).toMatchObject({ status: "needs-attention", errorCode: "jobs/conflict" });
    // Two chapters were under way; the third was not begun.
    expect(inOrder(model.asked)).toEqual([0, 1]);
  }));

test("a book whose content changed while the app was away is left to the reader, its old plan not applied", () =>
  withDom(async () => {
    const id = await restartedAt("changed", (data) => !!data.graph?.completed.length);
    const before = digests.sent().length;
    edition = "second";
    feed();
    const { jobs } = grapher();
    expect(await rested(jobs, id)).toMatchObject({ status: "needs-attention", errorCode: "memory/conflict" });
    await jobs.control(id, "resume");
    expect(await rested(jobs, id)).toMatchObject({ status: "needs-attention", errorCode: "memory/conflict" });
    expect(digests.sent()).toHaveLength(before);
  }));

test("content that changes as a restarted plan is taken up again stops it before anything is asked", () =>
  withDom(async () => {
    const id = await restartedAt("changing", (data) => !!data.graph?.completed.length);
    const asked = model.asked.length;
    const provider = feed();
    saved.controls.checkpointing = async (state) => {
      if (state.attempt?.phase !== "prepared") return;
      saved.controls.checkpointing = undefined;
      edition = "second";
      await provider.context.domains.library!.commands!.books.invalidateVirtualBook({
        providerId: "feed",
        key: "changing",
      });
    };
    const { jobs } = grapher();
    expect(await rested(jobs, id)).toMatchObject({ status: "needs-attention", errorCode: "memory/unavailable" });
    expect(model.asked).toHaveLength(asked);
  }));

test("an interrupted rebuild goes on with the chapters it had not reached", () =>
  withDom(async () => {
    const id = await restartedAt("rebuilt", (data) => data.graph?.completed.length === 2, "rebuild");
    const kept = checkpoint(id).graph!.completed;
    expect(kept).toHaveLength(1);
    feed();
    const { jobs } = grapher();
    expect(await rested(jobs, id)).toMatchObject({ status: "completed" });
    expect(count(model.asked, kept[0]!)).toBe(1);
    expect(new Set(digests.chapters()).size).toBe(3);
  }));

test("a run that left no plan behind is an unknown outcome until the reader resumes a finished one", () =>
  withDom(async () => {
    await book("planless");
    const step = graph("planless").steps[1]!;
    const attempt = (data: object) => ({
      attempt: {
        stepIndex: 0,
        dispatchId: "d",
        phase: "dispatching" as const,
        data: { kind: "book.graph", bookId: "planless", ...data },
      },
    });
    saved.leave("agent:global:grapher", "started", { title: "Map", steps: [step] }, attempt({ taskId: "gone" }));
    saved.leave(
      "agent:global:grapher",
      "ended",
      { title: "Map", steps: [step] },
      attempt({ taskId: "gone", terminal: { status: "failed" } }),
    );
    saved.leave(
      "agent:global:grapher",
      "done",
      { title: "Map", steps: [step] },
      attempt({ taskId: "gone", terminal: { status: "completed", taskId: "gone" } }),
    );
    const { jobs } = grapher();
    for (const id of ["started", "ended"])
      expect(await rested(jobs, id)).toMatchObject({ status: "needs-attention", errorCode: "jobs/outcome-unknown" });
    expect(saved.job("started").state.attempt!.phase).toBe("dispatching");
    expect(saved.job("ended").state.attempt!.phase).toBe("settled");
    expect(await rested(jobs, "done")).toMatchObject({ status: "completed" });
    expect(saved.job("done").state.results[0]!.receipt).toEqual({ status: "completed", taskId: "gone" });
    expect(model.asked).toEqual([]);

    const text = await jobs.start({ title: "Text", steps: [graph("planless").steps[0]!] });
    expect(await rested(jobs, text.id)).toMatchObject({ status: "completed" });
    // Nothing proves what the unfinished one did: resuming it does not run it blindly.
    await jobs.control("started", "resume");
    expect(await rested(jobs, "started")).toMatchObject({ errorCode: "jobs/outcome-unknown" });
    expect(model.asked).toEqual([]);
    await jobs.control("ended", "resume");
    expect(await rested(jobs, "ended")).toMatchObject({ status: "completed" });
    expect(inOrder(digests.chapters())).toEqual([0, 1, 2]);
  }));

test("a pass that stops at its chapter limit waits for the reader, who continues with the chapters left", () =>
  withDom(async () => {
    await book("limited");
    const { jobs, stop } = grapher();
    const { id } = await jobs.start(graph("limited", "catch-up", { maxChapters: 2 }));
    expect(await rested(jobs, id)).toMatchObject({
      status: "needs-attention",
      completedSteps: 1,
      errorCode: "jobs/step-incomplete",
    });
    expect(saved.job(id).state.attempt!.phase).toBe("settled");
    expect(inOrder(digests.chapters())).toEqual([0, 1]);
    // A restart alone does not spend the reader's model on the rest.
    await stop();
    saved.jobs.set(id, { ...saved.job(id), state: { ...saved.job(id).state, status: "running" } });
    const later = grapher();
    expect(await rested(later.jobs, id)).toMatchObject({ errorCode: "jobs/step-incomplete" });
    expect(inOrder(model.asked)).toEqual([0, 1]);

    // Once resumed it is under way again, so an exit does not ask the reader twice.
    exitAt((data) => !!data.graph && !data.terminal && data.graph.completed.length === 3);
    await later.jobs.control(id, "resume");
    await rested(later.jobs, id);
    await later.stop();
    saved.controls.checkpointing = undefined;
    expect(saved.job(id).state.status).toBe("running");
    const last = grapher();
    expect(await rested(last.jobs, id)).toMatchObject({ status: "completed" });
    expect(inOrder(model.asked)).toEqual([0, 1, 2]);
    expect(inOrder(digests.chapters())).toEqual([0, 1, 2]);
  }));

test("a digest whose reply was lost counts once; one the store refuses leaves its chapter pending", () =>
  withDom(async () => {
    await book("replies");
    const { jobs } = grapher();
    digests.controls.loseReply = true;
    const { id } = await jobs.start(graph("replies"));
    expect(await rested(jobs, id)).toMatchObject({ status: "completed" });
    expect(inOrder(digests.chapters())).toEqual([0, 1, 2]);
    expect(digests.sent()).toHaveLength(3);

    await book("raced");
    digests.controls.arriving = (chapter) => {
      if (chapter !== 2) return;
      digests.controls.arriving = undefined;
      digests.touch("raced", 2);
    };
    const raced = await jobs.start(graph("raced"));
    expect(await rested(jobs, raced.id)).toMatchObject({
      status: "needs-attention",
      errorCode: "jobs/step-incomplete",
    });
    expect(checkpoint(raced.id).terminal).toMatchObject({
      report: { failures: [{ chapterIndex: 2, errorCode: "memory/conflict" }] },
    });
  }));

test("catch-up digests only what is missing; a rebuild digests every chapter again", () =>
  withDom(async () => {
    await book("again");
    const { jobs } = grapher();
    for (const mode of ["catch-up", "catch-up", "rebuild"] as const) {
      const { id } = await jobs.start(graph("again", mode));
      expect(await rested(jobs, id)).toMatchObject({ status: "completed" });
      expect(model.asked).toHaveLength(mode === "rebuild" ? 6 : 3);
    }
    expect(digests.chapters()).toHaveLength(6);
  }));

test("cancelling while the model is asked ends the pass and keeps the digests already written", () =>
  withDom(async () => {
    await book("cancelled");
    const { jobs } = grapher();
    let cancelling: Promise<DurableJobSnapshot> | undefined;
    model.controls.arriving = (chapter) => {
      if (chapter === 2) cancelling ??= jobs.control([...saved.jobs.keys()][0]!, "cancel");
    };
    const { id } = await jobs.start(graph("cancelled"));
    expect(await rested(jobs, id)).toMatchObject({ status: "cancelled", completedSteps: 1 });
    await cancelling;
    expect(checkpoint(id).terminal).toMatchObject({ status: "cancelled" });
    expect(digests.chapters()).not.toContain(2);
    expect(inOrder(checkpoint(id).graph!.completed)).toEqual(inOrder(digests.chapters()));
  }));

test("without a model there is nothing to run, and the plan says why", () =>
  withDom(async () => {
    await book("modelless");
    await setSecretAsync("ai-api-key.custom", "");
    const { jobs } = grapher();
    const { id } = await jobs.start(graph("modelless"));
    expect(await rested(jobs, id)).toMatchObject({
      status: "needs-attention",
      completedSteps: 1,
      errorCode: "ai/not-configured",
    });
    expect(model.asked).toEqual([]);
    expect(digests.sent()).toEqual([]);
  }));

test("a saved plan that reaches past what the reader may know is refused before anything is asked", () =>
  withDom(async () => {
    const id = await restartedAt("spoilers", (data) => !!data.graph?.completed.length);
    // Meanwhile the book was found to be a story, read up to its second chapter.
    store.addBook("spoilers", {
      ...store.books.get("spoilers")!,
      narrativity: "narrative",
      spoilerSensitive: true,
      readingStatus: "reading",
      progress: { currentLocation: 1, totalLocations: 3, progressPercent: 33, cfi: null, href: "s1" },
    });
    const asked = model.asked.length;
    feed();
    const { jobs } = grapher();
    const refused = await rested(jobs, id);
    expect(refused).toMatchObject({ status: "needs-attention", errorCode: "memory/conflict" });
    expect(model.asked).toHaveLength(asked);
  }));
