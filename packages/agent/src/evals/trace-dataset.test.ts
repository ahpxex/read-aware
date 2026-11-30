import { describe, expect, test } from "bun:test";
import {
  buildRealTraces,
  drawPerStratum,
  evalTraceFromRun,
  interleaveStrata,
  junkReason,
  latestRunsPerScenario,
  readingOrder,
  seededRandom,
  stepsFromParts,
  traceStratum,
  type EvalBundle,
  type StoredMessage,
  type Trace,
} from "./trace-dataset";
import type { EvalRunRecord } from "./types";

function message(partial: Partial<StoredMessage> & Pick<StoredMessage, "id" | "role" | "seq">): StoredMessage {
  return {
    conversationId: "book-1",
    content: "",
    createdAt: `2026-08-01T00:00:${String(partial.seq).padStart(2, "0")}.000Z`,
    attachmentsJson: null,
    partsJson: null,
    error: null,
    ...partial,
  };
}

describe("junkReason", () => {
  test("flags greetings, keyboard mash and empty text only", () => {
    expect(junkReason("hi")).toBe("greeting");
    expect(junkReason("你好！")).toBe("greeting");
    expect(junkReason("Awdawdawdadwawd")).toBe("keyboard-mash");
    expect(junkReason("  ")).toBe("empty");
    expect(junkReason("我是谁")).toBeUndefined();
    expect(junkReason("context?")).toBeUndefined();
    expect(junkReason("immediately 的意思是啥")).toBeUndefined();
  });
});

describe("stepsFromParts", () => {
  test("maps tool parts and marks outputs cut by the persistence cap", () => {
    const long = `${"x".repeat(8_000)}\n…`;
    const steps = stepsFromParts(
      JSON.stringify([
        { type: "thinking", text: "plan" },
        { type: "tool", tool: "read_chapter", input: '{"around":"selection"}', state: "done", output: long },
        { type: "tool", tool: "search_book_text", input: "{}", state: "error", output: "boom" },
        { type: "text", text: "answer" },
      ]),
    );
    expect(steps.map((s) => s.kind)).toEqual(["thinking", "tool", "tool", "text"]);
    expect(steps[1]!.tool).toMatchObject({
      name: "read_chapter",
      args: { around: "selection" },
      outputTruncated: true,
    });
    expect(steps[2]!.tool).toMatchObject({ isError: true });
    expect(steps[2]!.tool!.outputTruncated).toBeUndefined();
  });
});

describe("buildRealTraces", () => {
  const messages: StoredMessage[] = [
    message({
      id: "u1",
      role: "user",
      seq: 1,
      content: "这段啥意思",
      attachmentsJson: JSON.stringify([{ kind: "selection", text: "原文", chapterHref: "c.xhtml" }]),
    }),
    message({
      id: "a1",
      role: "assistant",
      seq: 2,
      content: "解释",
      partsJson: JSON.stringify([{ type: "text", text: "解释" }]),
    }),
    message({ id: "u2", role: "user", seq: 3, content: "这段啥意思" }),
    message({ id: "u3", role: "user", seq: 4, content: "又臭又长没看懂" }),
    message({ id: "a3", role: "assistant", seq: 5, content: "", error: "provider failed" }),
    message({ id: "g1", role: "user", seq: 1, content: "hi", conversationId: "__global__" }),
    message({ id: "d1", role: "user", seq: 1, content: "这是啥意思", conversationId: "deleted-book" }),
  ];
  const traces = buildRealTraces({
    storeLabel: "test.db",
    conversations: [{ id: "book-1", clearedAt: "2026-08-01T00:00:02.000Z" }],
    messages,
    books: [{ id: "book-1", title: "卡拉马佐夫兄弟" }],
  });
  const byId = new Map(traces.map((t) => [t.id, t]));

  test("one trace per user message, ids from message ids", () => {
    expect([...byId.keys()].sort()).toEqual(["real:d1", "real:g1", "real:u1", "real:u2", "real:u3"]);
  });

  test("carries the selection, the answer and the reader's next message", () => {
    const first = byId.get("real:u1")!;
    expect(first.bookTitle).toBe("卡拉马佐夫兄弟");
    expect(first.query.selections).toEqual([{ text: "原文", chapterHref: "c.xhtml" }]);
    expect(first.responses[0]!.answer).toBe("解释");
    expect(first.signals.nextUserMessage).toBe("这段啥意思");
    expect(first.signals.clearedFromView).toBe(true);
    expect(first.provenance.model).toBe("unknown");
  });

  test("marks retries, unanswered queries and errors", () => {
    const retry = byId.get("real:u2")!;
    expect(retry.signals.repeatsPreviousQuery).toBe(true);
    expect(retry.signals.noAnswer).toBe(true);
    expect(retry.responses).toEqual([]);
    const failed = byId.get("real:u3")!;
    expect(failed.responses[0]!.error).toBe("provider failed");
    expect(failed.context.map((turn) => turn.text)).toEqual(["这段啥意思", "解释", "这段啥意思"]);
  });

  test("global threads have no book and junk is flagged, not dropped", () => {
    const greeting = byId.get("real:g1")!;
    expect(greeting.scope).toBe("global");
    expect(greeting.signals.junk).toBe("greeting");
  });

  test("a book thread stays a book thread after its book leaves the library", () => {
    const orphan = byId.get("real:d1")!;
    expect(orphan.scope).toBe("book");
    expect(orphan.bookId).toBe("deleted-book");
    expect(orphan.bookTitle).toBeUndefined();
  });
});

function run(partial: Partial<EvalRunRecord> & Pick<EvalRunRecord, "id" | "suiteId" | "scenarioId">): EvalRunRecord {
  return {
    variantId: "baseline",
    repetition: 1,
    executionIndex: 1,
    status: "passed",
    startedAt: "2026-11-16T00:00:00.000Z",
    finishedAt: "2026-11-16T00:00:01.000Z",
    input: {},
    telemetry: {} as EvalRunRecord["telemetry"],
    ...partial,
  };
}

function bundle(name: string, suiteId: string, createdAt: string, model: string, records: EvalRunRecord[]): EvalBundle {
  return {
    name,
    suiteId,
    createdAt,
    variants: [{ id: "baseline", metadata: { provider: "deepseek", model, thinkingLevel: "medium" } }],
    scenarioDescriptions: new Map([["s1", "scenario one"]]),
    records,
  };
}

describe("eval traces", () => {
  const config = { provider: "deepseek", model: "deepseek-flash", thinkingLevel: "medium" };
  const output = {
    turns: [
      {
        turn: 1,
        input: { text: "威望是什么", readingCursor: { chapterTitle: "第四章", bookProgress: 0.6 } },
        answer: "答",
        thinking: "想",
      },
    ],
    tools: [{ turn: 1, name: "query_book_graph", args: { names: ["威望"] }, output: { found: 1 } }],
    reviewEvidence: { scope: { kind: "book" }, books: [{ title: "乌合之众" }] },
    environment: "app-headless",
  };

  test("each scenario's newest run on the configured model is a candidate", () => {
    const older = bundle("a", "lebon", "2026-11-01", "deepseek-flash", [
      run({ id: "s1-old", suiteId: "lebon", scenarioId: "s1", output, startedAt: "2026-11-01T00:00:00.000Z" }),
      run({ id: "s2", suiteId: "lebon", scenarioId: "s2", output, startedAt: "2026-11-01T00:00:00.000Z" }),
    ]);
    const rerun = bundle("b", "lebon", "2026-11-16", "deepseek-flash", [
      run({ id: "s1-new", suiteId: "lebon", scenarioId: "s1", output, startedAt: "2026-11-16T00:00:00.000Z" }),
      run({ id: "s3-error", suiteId: "lebon", scenarioId: "s3", output, status: "error" }),
    ]);
    const otherModel = bundle("c", "lebon", "2026-11-20", "glm-5.3", [
      run({ id: "s1-glm", suiteId: "lebon", scenarioId: "s1", output, startedAt: "2026-11-20T00:00:00.000Z" }),
    ]);
    expect(latestRunsPerScenario([older, rerun, otherModel], config).map((c) => c.run.id)).toEqual(["s1-new", "s2"]);
  });

  test("maps a run to a trace without its assessment", () => {
    const record = run({
      id: "lebon:s1:baseline:1",
      suiteId: "lebon",
      scenarioId: "s1",
      output,
      assessment: { passed: true, score: 1, checks: [] },
    });
    const trace = evalTraceFromRun(bundle("b", "lebon", "2026-11-16", "deepseek-flash", [record]), record)!;
    expect(trace.id).toBe("eval:b:lebon:s1:baseline:1");
    expect(trace.bookTitle).toBe("乌合之众");
    expect(trace.turns[0]!.query.readingCursor).toEqual({ chapterTitle: "第四章", bookProgress: 0.6 });
    expect(trace.turns[0]!.steps.map((s) => s.kind)).toEqual(["thinking", "tool", "text"]);
    expect(JSON.stringify(trace)).not.toContain("assessment");
    // The run's pass/fail status is the assertion verdict; it must not reach the annotator.
    expect(JSON.stringify(trace)).not.toContain('"passed"');
    expect("status" in trace).toBe(false);
    expect(trace.provenance).toMatchObject({ model: "deepseek-flash", environment: "app-headless" });
  });
});

describe("sampling and order", () => {
  test("strata: one per library book, removed books together, global threads together", () => {
    const real = (conversationId: string, scope: "book" | "global", bookTitle?: string) =>
      ({
        source: "real",
        conversationId,
        scope,
        ...(scope === "book" ? { bookId: conversationId } : {}),
        ...(bookTitle ? { bookTitle } : {}),
      }) as Trace;
    expect(traceStratum(real("b1", "book", "卡拉马佐夫兄弟"))).toBe("real:book:b1");
    expect(traceStratum(real("gone-1", "book"))).toBe(traceStratum(real("gone-2", "book")));
    expect(traceStratum(real("thread-a", "global"))).toBe(traceStratum(real("__global__", "global")));
    expect(traceStratum({ source: "eval", suiteId: "lebon" } as Trace)).toBe("eval:lebon");
  });

  test("the same seed gives the same draw", () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ id: i, group: i % 3 === 0 ? "a" : "b" }));
    const draw = (seed: number) => drawPerStratum(items, (x) => x.group, 2, seededRandom(seed)).map((x) => x.id);
    expect(draw(7)).toEqual(draw(7));
    expect(draw(7)).toHaveLength(4);
  });

  test("interleaving spreads a prefix across strata", () => {
    const items = [...Array.from({ length: 10 }, (_, i) => ({ g: "big", i })), { g: "small", i: 99 }];
    const order = interleaveStrata(items, (x) => x.g, seededRandom(1));
    expect(
      order
        .slice(0, 2)
        .map((x) => x.g)
        .sort(),
    ).toEqual(["big", "small"]);
  });

  test("real and eval alternate at the ratio and junk goes last", () => {
    const real = (id: string, junk?: "greeting"): Trace =>
      ({
        id,
        source: "real",
        conversationId: id,
        signals: { repeatsPreviousQuery: false, noAnswer: false, clearedFromView: false, ...(junk ? { junk } : {}) },
      }) as Trace;
    const evalTrace = (id: string): Trace => ({ id, source: "eval", suiteId: id }) as Trace;
    const order = readingOrder([real("r1"), real("r2"), real("j", "greeting"), evalTrace("e1"), evalTrace("e2")], {
      realShare: 2,
      evalShare: 1,
      random: seededRandom(3),
    });
    expect(order.map((t) => t.source)).toEqual(["real", "real", "eval", "eval", "real"]);
    expect(order[order.length - 1]!.id).toBe("j");
  });
});
