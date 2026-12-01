/**
 * The annotator's queue over a trace dataset: which traces a filter shows,
 * where to go next, where to resume, how far along each reading block is.
 * Pure; the pages and hooks call it with the dataset and the annotations.
 */
import {
  annotationState,
  isSettled,
  type AnnotationState,
  type TraceAnnotation,
} from "../../../src/evals/trace-annotations";
import { READING_BLOCKS, readingBlock, type ReadingBlock, type Trace } from "../../../src/evals/trace-dataset";
import type { OrderedTrace } from "../../../src/evals/trace-annotation-store";

export type { OrderedTrace };

/** What the annotator wants to see: everything, what still needs work, or one outcome. */
export type StateFilter = "all" | "todo" | "fail" | "defer" | "excluded" | "pass";

export const STATE_FILTERS: ReadonlyArray<{ value: StateFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "todo", label: "待标" },
  { value: "fail", label: "不通过" },
  { value: "defer", label: "待定" },
  { value: "excluded", label: "已排除" },
  { value: "pass", label: "通过" },
];

export type SourceFilter = "all" | Trace["source"];

export const SOURCE_FILTERS: ReadonlyArray<{ value: SourceFilter; label: string }> = [
  { value: "all", label: "全部来源" },
  { value: "replay", label: "重放" },
  { value: "eval", label: "评测" },
  { value: "real", label: "真实对话" },
];

export type BlockFilter = "all" | ReadingBlock;

export const BLOCK_LABELS: Record<ReadingBlock, string> = {
  current: "当前系统",
  earlier: "旧对话",
  superseded: "已被重放取代",
  flagged: "规则标记",
};

export const SOURCE_LABELS: Record<Trace["source"], string> = {
  replay: "重放",
  eval: "评测",
  real: "真实对话",
};

export interface TraceFilter {
  state: StateFilter;
  source: SourceFilter;
  block: BlockFilter;
  /** Case-insensitive text search over the question, the answers and the note. */
  query: string;
}

export const DEFAULT_FILTER: TraceFilter = { state: "all", source: "all", block: "all", query: "" };

export type AnnotationLookup = (traceId: string) => TraceAnnotation | undefined;

export function stateOf(trace: Trace, annotations: AnnotationLookup): AnnotationState {
  return annotationState(annotations(trace.id));
}

/** Needs work in this pass: nothing decided, or failed without the why. Deferred traces wait for their own pass. */
export function isTodo(state: AnnotationState): boolean {
  return state === "open" || state === "needs-note";
}

function matchesState(state: AnnotationState, annotation: TraceAnnotation | undefined, filter: StateFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "todo":
      return isTodo(state);
    case "fail":
      return state !== "excluded" && annotation?.verdict === "fail";
    case "defer":
      return state === "deferred";
    case "excluded":
      return state === "excluded";
    case "pass":
      return state === "done" && annotation?.verdict === "pass";
  }
}

/** All visible text of a trace, for search. */
export function searchableText(trace: Trace): string {
  const parts: string[] = [trace.bookTitle ?? ""];
  if (trace.source === "eval")
    for (const turn of trace.turns)
      parts.push(turn.query.text, turn.answer, ...turn.query.selections.map((s) => s.text));
  else {
    parts.push(trace.query.text, ...trace.query.selections.map((s) => s.text));
    if (trace.source === "replay") parts.push(trace.response.answer);
    else parts.push(...trace.responses.map((r) => r.answer), trace.signals.nextUserMessage ?? "");
  }
  return parts.join("\n").toLowerCase();
}

export function matchesFilter(trace: Trace, filter: TraceFilter, annotations: AnnotationLookup): boolean {
  if (filter.source !== "all" && trace.source !== filter.source) return false;
  if (filter.block !== "all" && readingBlock(trace) !== filter.block) return false;
  const annotation = annotations(trace.id);
  if (!matchesState(annotationState(annotation), annotation, filter.state)) return false;
  const query = filter.query.trim().toLowerCase();
  if (query && !searchableText(trace).includes(query) && !(annotation?.note ?? "").toLowerCase().includes(query))
    return false;
  return true;
}

/**
 * Next / previous matching trace in reading order, relative to `current`. The
 * current trace need not match (it often stops matching the moment it is
 * labeled, as under 待标), so the queue never jumps back or skips.
 */
export function neighbor(
  traces: readonly OrderedTrace[],
  current: OrderedTrace,
  direction: 1 | -1,
  matches: (trace: OrderedTrace) => boolean,
): OrderedTrace | undefined {
  if (direction === 1) return traces.find((trace) => trace.order > current.order && matches(trace));
  for (let index = traces.length - 1; index >= 0; index--) {
    const trace = traces[index]!;
    if (trace.order < current.order && matches(trace)) return trace;
  }
  return undefined;
}

/** Where to pick up: the first trace in reading order that still needs work and passes the filter. */
export function resumePoint(
  traces: readonly OrderedTrace[],
  matches: (trace: OrderedTrace) => boolean,
  annotations: AnnotationLookup,
): OrderedTrace | undefined {
  return (
    traces.find((trace) => matches(trace) && isTodo(stateOf(trace, annotations))) ??
    traces.find((trace) => matches(trace))
  );
}

export interface BlockProgress {
  block: ReadingBlock;
  total: number;
  settled: number;
}

export interface Progress {
  blocks: BlockProgress[];
  /** Failures with their note: the raw material for axial coding. */
  failures: number;
  deferred: number;
  needsNote: number;
}

/**
 * The book's stopping rule for open coding: at least this many failing traces,
 * and new kinds of failure have stopped appearing.
 */
export const OPEN_CODING_FAILURE_TARGET = 20;

export function progressOf(traces: readonly Trace[], annotations: AnnotationLookup): Progress {
  const blocks = READING_BLOCKS.map((block) => ({ block, total: 0, settled: 0 }));
  let failures = 0;
  let deferred = 0;
  let needsNote = 0;
  for (const trace of traces) {
    const entry = blocks.find((b) => b.block === readingBlock(trace))!;
    entry.total += 1;
    const annotation = annotations(trace.id);
    const state = annotationState(annotation);
    if (isSettled(state)) entry.settled += 1;
    if (state === "done" && annotation?.verdict === "fail") failures += 1;
    if (state === "deferred") deferred += 1;
    if (state === "needs-note") needsNote += 1;
  }
  return { blocks: blocks.filter((b) => b.total > 0), failures, deferred, needsNote };
}

function oneOf<T extends string>(value: string | null, options: ReadonlyArray<{ value: T }>, fallback: T): T {
  return options.some((option) => option.value === value) ? (value as T) : fallback;
}

const BLOCK_FILTERS: ReadonlyArray<{ value: BlockFilter }> = [
  { value: "all" },
  ...READING_BLOCKS.map((value) => ({ value })),
];

/** The filter lives in the URL so a reload or a shared link keeps it. */
export function filterFromParams(params: URLSearchParams): TraceFilter {
  return {
    state: oneOf(params.get("state"), STATE_FILTERS, DEFAULT_FILTER.state),
    source: oneOf(params.get("source"), SOURCE_FILTERS, DEFAULT_FILTER.source),
    block: oneOf(params.get("block"), BLOCK_FILTERS, DEFAULT_FILTER.block),
    query: params.get("q") ?? "",
  };
}

export function filterToParams(filter: TraceFilter, params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  const set = (key: string, value: string, fallback: string) => {
    if (value === fallback) next.delete(key);
    else next.set(key, value);
  };
  set("state", filter.state, DEFAULT_FILTER.state);
  set("source", filter.source, DEFAULT_FILTER.source);
  set("block", filter.block, DEFAULT_FILTER.block);
  set("q", filter.query, "");
  return next;
}
