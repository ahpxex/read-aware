import { describe, expect, test } from "bun:test";
import type { TraceAnnotation } from "../../../src/evals/trace-annotations";
import {
  DEFAULT_FILTER,
  filterFromParams,
  filterToParams,
  matchesFilter,
  neighbor,
  progressOf,
  resumePoint,
  type OrderedTrace,
} from "./queue";

const real = (order: number, extra: Record<string, unknown> = {}): OrderedTrace =>
  ({
    order,
    id: `real:${order}`,
    source: "real",
    scope: "book",
    bookTitle: "书",
    stepsRecorded: true,
    query: { text: `问题${order}`, selections: [], otherAttachments: [] },
    responses: [{ answer: `回答${order}`, steps: [] }],
    signals: { repeatsPreviousQuery: false, noAnswer: false, clearedFromView: false },
    ...extra,
  }) as unknown as OrderedTrace;

const traces = [real(1), real(2), real(3), real(4, { stepsRecorded: false })];
const lookup = (entries: Record<string, Partial<TraceAnnotation>>) => (id: string) =>
  entries[id] ? ({ traceId: id, note: "", updatedAt: "", ...entries[id] } as TraceAnnotation) : undefined;

describe("trace queue", () => {
  test("next and previous stay relative to the current trace even when it stops matching", () => {
    const annotations = lookup({ "real:2": { verdict: "pass" } });
    const todo = (t: OrderedTrace) => matchesFilter(t, { ...DEFAULT_FILTER, state: "todo" }, annotations);
    expect(neighbor(traces, traces[1]!, 1, todo)?.order).toBe(3);
    expect(neighbor(traces, traces[1]!, -1, todo)?.order).toBe(1);
    expect(neighbor(traces, traces[3]!, 1, todo)).toBeUndefined();
  });

  test("resume at the first trace that still needs work, a failure without its note included", () => {
    const annotations = lookup({ "real:1": { verdict: "pass" }, "real:2": { verdict: "fail" } });
    expect(resumePoint(traces, () => true, annotations)?.order).toBe(2);
    const allDone = lookup({
      "real:1": { verdict: "pass" },
      "real:2": { verdict: "defer" },
      "real:3": { exclusion: "not-a-question" },
      "real:4": { verdict: "pass" },
    });
    expect(resumePoint(traces, () => true, allDone)?.order).toBe(1);
  });

  test("filters: outcome, block and text search over question, answer and note", () => {
    const annotations = lookup({
      "real:1": { verdict: "fail", note: "没读原文" },
      "real:3": { verdict: "fail", note: "", exclusion: "not-a-question" },
    });
    const ids = (filter: Partial<typeof DEFAULT_FILTER>) =>
      traces.filter((t) => matchesFilter(t, { ...DEFAULT_FILTER, ...filter }, annotations)).map((t) => t.order);
    expect(ids({ state: "fail" })).toEqual([1]);
    expect(ids({ state: "excluded" })).toEqual([3]);
    expect(ids({ block: "earlier" })).toEqual([4]);
    expect(ids({ query: "原文" })).toEqual([1]);
    expect(ids({ query: "回答2" })).toEqual([2]);
  });

  test("progress counts settled traces per block and failures with notes", () => {
    const annotations = lookup({
      "real:1": { verdict: "fail", note: "x" },
      "real:2": { verdict: "fail" },
      "real:4": { verdict: "pass" },
    });
    const progress = progressOf(traces, annotations);
    expect(progress.blocks).toEqual([
      { block: "current", total: 3, settled: 1 },
      { block: "earlier", total: 1, settled: 1 },
    ]);
    expect(progress.failures).toBe(1);
    expect(progress.needsNote).toBe(1);
  });

  test("the filter round-trips through the URL and ignores unknown values", () => {
    const filter = { state: "fail", source: "replay", block: "current", query: "剧透" } as const;
    expect(filterFromParams(filterToParams(filter, new URLSearchParams("trace=x")))).toEqual(filter);
    expect(filterFromParams(new URLSearchParams("state=bogus"))).toEqual(DEFAULT_FILTER);
    expect(filterToParams(DEFAULT_FILTER, new URLSearchParams("trace=x")).toString()).toBe("trace=x");
  });
});
