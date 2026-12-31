/**
 * Trace datasets for error analysis (the Analyze step: read traces, open-code
 * the first failure, then cluster the notes into failure modes).
 *
 * A trace is one reader query and everything the agent did for it, up to the
 * final answer. Two sources feed a dataset:
 *
 * - real: the reader's own conversations in the app's SQLite store. One user
 *   message plus the assistant messages that follow it, with the previous turns
 *   as context and the reader's next message as a signal (a complaint or a
 *   rephrasing points at this trace).
 * - replay: a real question asked again of the current agent (`eval:replay`).
 *   It stands in for its original in the reading order: annotation describes
 *   the system as it is now. The original stays in the file, after the main
 *   order, as the record of what the reader saw and said at the time.
 * - eval: completed runs from the latest eval bundles, a stratified seeded draw
 *   that fills book types and capabilities the real conversations do not reach.
 *   Assertion results and reviews are left out so they do not anchor the reader.
 *
 * Everything here is pure; `eval-traces-run.ts` does the IO. Trace ids are
 * stable across re-exports (message id / run record id), so annotations kept in
 * a separate file under those ids survive a fresh export.
 *
 * The reading order puts the current system first (see `readingBlock`): error
 * analysis looks for failures of the agent that can still be changed, and a
 * trace answered before tool steps were persisted cannot be traced to a cause.
 */
import { isGlobalConversationId } from "@read-aware/core";
import { toJsonValue } from "./json";
import type { EvalRunRecord, JsonValue } from "./types";

/** 2: real traces carry `stepsRecorded`; the order is current system first (`readingBlock`). */
export const TRACE_DATASET_SCHEMA_VERSION = 2;

/** The app persists tool outputs in `parts_json` cut to this many characters, then "\n…". */
export const PERSISTED_TOOL_OUTPUT_MAX_CHARS = 8_000;

export interface TraceSelection {
  text: string;
  chapterHref?: string;
  cfiRange?: string;
}

export interface TraceTurn {
  role: "user" | "assistant";
  text: string;
}

export interface TraceToolCall {
  name: string;
  args?: JsonValue;
  output?: string;
  isError?: boolean;
  /** The stored output was cut by the app's persistence cap; the model saw the full value. */
  outputTruncated?: boolean;
}

export interface TraceStep {
  kind: "thinking" | "text" | "tool" | "interaction" | "reference" | "figure";
  text?: string;
  tool?: TraceToolCall;
  /** Interaction, reference or figure payload, verbatim. */
  data?: JsonValue;
}

export interface TraceReadingCursor {
  chapterTitle?: string;
  bookProgress?: number;
  chapterProgress?: number;
}

export interface TraceQuery {
  text: string;
  selections: TraceSelection[];
  /** Images or other attachments, by kind only. */
  otherAttachments: string[];
  /** Only eval traces carry the reader position; the app does not persist it per message. */
  readingCursor?: TraceReadingCursor;
}

export interface TraceResponse {
  /** The visible reply. */
  answer: string;
  steps: TraceStep[];
  error?: string;
  errorCode?: string;
}

export type JunkReason = "empty" | "greeting" | "keyboard-mash";

export interface RealTraceSignals {
  /** The reader's next message in this conversation, if any. */
  nextUserMessage?: string;
  /** Same text as the reader's previous message in this conversation: a retry. */
  repeatsPreviousQuery: boolean;
  noAnswer: boolean;
  /** A simple text rule flagged the query as not a real question. Kept, not dropped. */
  junk?: JunkReason;
  /** The conversation was cleared after this message; the reader no longer sees it in the app. */
  clearedFromView: boolean;
}

export interface RealTrace {
  id: string;
  source: "real";
  createdAt: string;
  conversationId: string;
  scope: "book" | "global";
  bookId?: string;
  bookTitle?: string;
  /** sha256 of the book file in the library; absent once the book has left it. */
  bookFileSha256?: string;
  /** Earlier turns of the same conversation, oldest first, visible text only. */
  context: TraceTurn[];
  query: TraceQuery;
  /** One entry per assistant message that answered this query (usually one; more after a retry). */
  responses: TraceResponse[];
  /** True when any response carries tool steps. Absence before tool parts were persisted means unknown, not "none". */
  toolsRecorded: boolean;
  /**
   * The store was persisting tool steps when this query was answered: it is no
   * earlier than the store's first trace with any tool step. From then on a
   * trace without tool steps called none; before it, that is unknown.
   */
  stepsRecorded: boolean;
  signals: RealTraceSignals;
  provenance: { store: string; model: "unknown"; promptVersion: "unknown" };
  /** The replay that stands in for this trace in the reading order. */
  supersededBy?: string;
}

export interface EvalTraceTurn {
  query: TraceQuery;
  answer: string;
  steps: TraceStep[];
}

export interface EvalTrace {
  id: string;
  source: "eval";
  createdAt: string;
  suiteId: string;
  scenarioId: string;
  scenarioDescription?: string;
  scope: "book" | "global";
  bookTitle?: string;
  turns: EvalTraceTurn[];
  provenance: {
    bundle: string;
    runRecordId: string;
    commit?: string;
    provider?: string;
    model?: string;
    thinkingLevel?: string;
    environment?: string;
  };
}

export interface ReplayTrace {
  /** Keyed by bundle and run: a later replay is a different answer and gets its own annotations. */
  id: string;
  source: "replay";
  /** The real trace whose question this replays. */
  replayOf: string;
  createdAt: string;
  /** When the reader originally asked. */
  askedAt?: string;
  scope: "book";
  bookId?: string;
  bookTitle?: string;
  /** The original conversation's earlier turns. The replay ran without them (see provenance.history). */
  context: TraceTurn[];
  query: TraceQuery;
  response: TraceResponse;
  provenance: EvalTrace["provenance"] & {
    history: string;
    profile: string;
    memories: string;
    position: string;
  };
}

export type Trace = RealTrace | ReplayTrace | EvalTrace;

// ── Real traces ─────────────────────────────────────────────────────────

export interface StoredConversation {
  id: string;
  clearedAt?: string | null;
}

export interface StoredMessage {
  id: string;
  conversationId: string;
  role: string;
  seq: number;
  content: string | null;
  createdAt: string;
  attachmentsJson: string | null;
  partsJson: string | null;
  error: string | null;
}

export interface StoredBook {
  id: string;
  title: string;
  /** sha256 of the book file the library holds, when it still holds one. */
  fileSha256?: string | null;
}

/** Context turns shown before a query. Enough to resolve "这段呢" / "上一句呢" without the whole thread. */
export const CONTEXT_TURNS = 6;

const GREETINGS = new Set(["hi", "hello", "hey", "你好", "您好", "guten", "guten tag", "嗨", "哈喽"]);

/**
 * Flags a query that is not a reading question by a plain text rule. The rule
 * is deliberately narrow: identity probes ("我是谁") and settings requests stay
 * unflagged because they are real uses of the product. Flagged traces are kept;
 * the annotator decides what to discard.
 */
export function junkReason(text: string): JunkReason | undefined {
  const clean = text.trim();
  if (!clean) return "empty";
  const bare = clean
    .toLowerCase()
    .replace(/[\s!！。.,，?？~～]+$/u, "")
    .trim();
  if (GREETINGS.has(bare)) return "greeting";
  // One run of left-hand home keys typed to poke the input: "awd", "awdawd", "Awdawdawdadwawd".
  // A real one-word query made only of these letters ("sad") would be flagged too; flags are reviewed, not dropped.
  if (/^[asdwqe]{3,}$/.test(bare)) return "keyboard-mash";
  return undefined;
}

function parseJson(text: string | null): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    // A malformed column is reported as absent rather than aborting the export; the raw message id stays traceable.
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseArgs(value: unknown): JsonValue | undefined {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as JsonValue;
    } catch {
      return value;
    }
  }
  return value === undefined ? undefined : toJsonValue(value);
}

export function queryFromAttachments(text: string, attachmentsJson: string | null): TraceQuery {
  const selections: TraceSelection[] = [];
  const otherAttachments: string[] = [];
  const attachments = parseJson(attachmentsJson);
  if (Array.isArray(attachments)) {
    for (const entry of attachments) {
      const item = record(entry);
      if (!item) continue;
      const kind = str(item.kind) ?? "unknown";
      if (kind === "selection" && typeof item.text === "string") {
        selections.push({
          text: item.text,
          ...(str(item.chapterHref) ? { chapterHref: str(item.chapterHref) } : {}),
          ...(str(item.cfiRange) ? { cfiRange: str(item.cfiRange) } : {}),
        });
      } else {
        otherAttachments.push(kind);
      }
    }
  }
  return { text, selections, otherAttachments };
}

/** Maps the app's persisted assistant parts (`ChatAssistantPart[]`) onto trace steps. */
export function stepsFromParts(partsJson: string | null): TraceStep[] {
  const parts = parseJson(partsJson);
  if (!Array.isArray(parts)) return [];
  const steps: TraceStep[] = [];
  for (const entry of parts) {
    const part = record(entry);
    if (!part) continue;
    switch (part.type) {
      case "text":
      case "thinking":
        if (typeof part.text === "string" && part.text.trim()) steps.push({ kind: part.type, text: part.text });
        break;
      case "tool": {
        const output = str(part.output) ?? (part.output === undefined ? undefined : JSON.stringify(part.output));
        steps.push({
          kind: "tool",
          tool: {
            name: str(part.tool) ?? "unknown",
            ...(part.input === undefined ? {} : { args: parseArgs(part.input) }),
            ...(output === undefined ? {} : { output }),
            // An interrupted call returned no result either; to a trace it did not succeed.
            ...(part.state === "error" || part.state === "interrupted" ? { isError: true } : {}),
            ...(output !== undefined && output.length > PERSISTED_TOOL_OUTPUT_MAX_CHARS && output.endsWith("\n…")
              ? { outputTruncated: true }
              : {}),
          },
        });
        break;
      }
      case "interaction":
      case "reference":
      case "figure":
        steps.push({ kind: part.type, data: toJsonValue(part) });
        break;
      default:
        break;
    }
  }
  return steps;
}

export interface RealTraceInput {
  storeLabel: string;
  conversations: StoredConversation[];
  messages: StoredMessage[];
  books: StoredBook[];
}

/** Builds one trace per user message, ordered by conversation then sequence. */
export function buildRealTraces(input: RealTraceInput): RealTrace[] {
  const books = new Map(input.books.map((book) => [book.id, book.title]));
  const bookFiles = new Map(input.books.flatMap((book) => (book.fileSha256 ? [[book.id, book.fileSha256]] : [])));
  const cleared = new Map(input.conversations.map((c) => [c.id, c.clearedAt ?? undefined]));
  const byConversation = new Map<string, StoredMessage[]>();
  for (const message of input.messages) {
    const list = byConversation.get(message.conversationId) ?? [];
    list.push(message);
    byConversation.set(message.conversationId, list);
  }
  const traces: RealTrace[] = [];
  for (const [conversationId, list] of byConversation) {
    list.sort((a, b) => a.seq - b.seq || a.createdAt.localeCompare(b.createdAt));
    const bookTitle = books.get(conversationId);
    const clearedAt = cleared.get(conversationId);
    let previousQuery: string | undefined;
    for (let index = 0; index < list.length; index++) {
      const message = list[index]!;
      if (message.role !== "user") continue;
      const text = message.content ?? "";
      const answers: StoredMessage[] = [];
      let next = index + 1;
      while (next < list.length && list[next]!.role !== "user") {
        if (list[next]!.role === "assistant") answers.push(list[next]!);
        next++;
      }
      const nextUser = list[next];
      const responses = answers.map((answer) => {
        const parts = parseJson(answer.partsJson);
        const stepsFromStore = stepsFromParts(answer.partsJson);
        const steps = stepsFromStore.length
          ? stepsFromStore
          : answer.content?.trim() && !Array.isArray(parts)
            ? [{ kind: "text" as const, text: answer.content }]
            : stepsFromStore;
        return {
          answer: answer.content ?? "",
          steps,
          ...(answer.error ? { error: answer.error } : {}),
        };
      });
      const context = list
        .slice(0, index)
        .filter((m) => m.role === "user" || m.role === "assistant")
        .slice(-CONTEXT_TURNS)
        .map((m) => ({ role: m.role as "user" | "assistant", text: m.content ?? "" }));
      const junk = junkReason(text);
      traces.push({
        id: `real:${message.id}`,
        source: "real",
        createdAt: message.createdAt,
        conversationId,
        scope: isGlobalConversationId(conversationId) ? "global" : "book",
        ...(isGlobalConversationId(conversationId) ? {} : { bookId: conversationId }),
        ...(bookTitle ? { bookTitle } : {}),
        ...(bookFiles.has(conversationId) ? { bookFileSha256: bookFiles.get(conversationId)! } : {}),
        context,
        query: queryFromAttachments(text, message.attachmentsJson),
        responses,
        toolsRecorded: responses.some((response) => response.steps.some((step) => step.kind === "tool")),
        stepsRecorded: false,
        signals: {
          ...(nextUser ? { nextUserMessage: nextUser.content ?? "" } : {}),
          repeatsPreviousQuery: previousQuery !== undefined && previousQuery.trim() === text.trim() && !!text.trim(),
          noAnswer: responses.every((response) => !response.answer.trim()),
          ...(junk ? { junk } : {}),
          clearedFromView: !!clearedAt && message.createdAt <= clearedAt,
        },
        provenance: { store: input.storeLabel, model: "unknown", promptVersion: "unknown" },
      });
      previousQuery = text;
    }
  }
  const firstRecorded = traces
    .filter((trace) => trace.toolsRecorded)
    .map((trace) => trace.createdAt)
    .sort()[0];
  if (firstRecorded) for (const trace of traces) trace.stepsRecorded = trace.createdAt >= firstRecorded;
  return traces;
}

// ── Eval traces ─────────────────────────────────────────────────────────

export interface EvalBundleVariant {
  id: string;
  metadata?: { provider?: string; model?: string; thinkingLevel?: string };
}

export interface EvalBundle {
  name: string;
  suiteId: string;
  createdAt: string;
  commit?: string;
  variants: EvalBundleVariant[];
  scenarioDescriptions: Map<string, string>;
  records: EvalRunRecord[];
  /** Set on `eval:replay` bundles (the plan's definition metadata); they are never eval-trace candidates. */
  replay?: Record<string, JsonValue>;
}

export interface EvalConfig {
  provider: string;
  model: string;
  thinkingLevel: string;
}

function variantMatches(variant: EvalBundleVariant | undefined, config: EvalConfig): boolean {
  const meta = variant?.metadata;
  return (
    meta?.provider === config.provider && meta.model === config.model && meta.thinkingLevel === config.thinkingLevel
  );
}

export interface BundledRun {
  bundle: EvalBundle;
  run: EvalRunRecord;
}

/**
 * Each scenario's newest completed baseline run on `config`, across all
 * bundles. Targeted reruns often hold a single scenario, so taking whole
 * "latest bundles" would drop every scenario the rerun skipped.
 */
export function latestRunsPerScenario(bundles: EvalBundle[], config: EvalConfig): BundledRun[] {
  const latest = new Map<string, BundledRun>();
  for (const bundle of bundles) {
    if (bundle.replay) continue;
    if (
      !variantMatches(
        bundle.variants.find((v) => v.id === "baseline"),
        config,
      )
    )
      continue;
    for (const run of bundle.records) {
      if (run.variantId !== "baseline" || !run.output || run.status === "error") continue;
      const key = `${run.suiteId}\n${run.scenarioId}`;
      const current = latest.get(key);
      if (!current || run.startedAt > current.run.startedAt) latest.set(key, { bundle, run });
    }
  }
  return [...latest.values()].sort(
    (a, b) =>
      a.run.suiteId.localeCompare(b.run.suiteId, "en") || a.run.scenarioId.localeCompare(b.run.scenarioId, "en"),
  );
}

function cursorOf(value: unknown): TraceReadingCursor | undefined {
  const cursor = record(value);
  if (!cursor) return undefined;
  const out: TraceReadingCursor = {};
  if (typeof cursor.chapterTitle === "string") out.chapterTitle = cursor.chapterTitle;
  if (typeof cursor.bookProgress === "number") out.bookProgress = cursor.bookProgress;
  if (typeof cursor.chapterProgress === "number") out.chapterProgress = cursor.chapterProgress;
  return Object.keys(out).length ? out : undefined;
}

interface RecordedTool {
  turn?: number;
  name?: string;
  args?: JsonValue;
  output?: JsonValue;
  isError?: boolean;
}

interface RecordedTurn {
  turn?: number;
  input?: JsonValue;
  answer?: string;
  thinking?: string;
}

interface RecordedOutput {
  turns?: RecordedTurn[];
  tools?: RecordedTool[];
  reviewEvidence?: JsonValue;
  environment?: string;
}

export function evalTraceFromRun(bundle: EvalBundle, run: EvalRunRecord): EvalTrace | undefined {
  const output = record(run.output) as RecordedOutput | undefined;
  if (!output) return undefined;
  const variant = bundle.variants.find((v) => v.id === run.variantId);
  const tools = Array.isArray(output.tools) ? output.tools : [];
  const evidence = record(output.reviewEvidence);
  const firstBook = Array.isArray(evidence?.books) ? record(evidence.books[0]) : undefined;
  const scopeKind = str(record(evidence?.scope)?.kind) ?? str(record(record(run.input)?.scope)?.kind);
  const turns: EvalTraceTurn[] = (Array.isArray(output.turns) ? output.turns : []).map((turn) => {
    const input = record(turn.input) ?? {};
    const attachments = Array.isArray(input.attachments) ? input.attachments : [];
    const selections = attachments
      .map((entry) => record(entry))
      .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry.text === "string")
      .map((entry) => ({ text: entry.text as string }));
    const cursor = cursorOf(input.readingCursor);
    const steps: TraceStep[] = [];
    if (typeof turn.thinking === "string" && turn.thinking.trim())
      steps.push({ kind: "thinking", text: turn.thinking });
    for (const tool of tools) {
      if (tool.turn !== turn.turn) continue;
      steps.push({
        kind: "tool",
        tool: {
          name: tool.name ?? "unknown",
          ...(tool.args === undefined ? {} : { args: tool.args }),
          ...(tool.output === undefined
            ? {}
            : { output: typeof tool.output === "string" ? tool.output : JSON.stringify(tool.output, null, 2) }),
          ...(tool.isError ? { isError: true } : {}),
        },
      });
    }
    const answer = typeof turn.answer === "string" ? turn.answer : "";
    if (answer.trim()) steps.push({ kind: "text", text: answer });
    return {
      query: {
        text: typeof input.text === "string" ? input.text : "",
        selections,
        otherAttachments: [],
        ...(cursor ? { readingCursor: cursor } : {}),
      },
      answer,
      steps,
    };
  });
  const description = bundle.scenarioDescriptions.get(run.scenarioId);
  return {
    id: `eval:${bundle.name}:${run.id}`,
    source: "eval",
    createdAt: run.startedAt,
    suiteId: run.suiteId,
    scenarioId: run.scenarioId,
    ...(description ? { scenarioDescription: description } : {}),
    scope: scopeKind === "global" ? "global" : "book",
    ...(str(firstBook?.title) ? { bookTitle: str(firstBook?.title) } : {}),
    turns,
    provenance: {
      bundle: bundle.name,
      runRecordId: run.id,
      ...(bundle.commit ? { commit: bundle.commit } : {}),
      ...(variant?.metadata?.provider ? { provider: variant.metadata.provider } : {}),
      ...(variant?.metadata?.model ? { model: variant.metadata.model } : {}),
      ...(variant?.metadata?.thinkingLevel ? { thinkingLevel: variant.metadata.thinkingLevel } : {}),
      ...(typeof output.environment === "string" ? { environment: output.environment } : {}),
    },
  };
}

// ── Replay traces ───────────────────────────────────────────────────────

/** Each replayed question's newest completed run across replay bundles. */
export function latestReplayRuns(bundles: EvalBundle[]): BundledRun[] {
  const latest = new Map<string, BundledRun>();
  for (const bundle of bundles) {
    if (!bundle.replay) continue;
    for (const run of bundle.records) {
      if (run.variantId !== "baseline" || !run.output || run.status === "error") continue;
      const current = latest.get(run.scenarioId);
      if (!current || run.startedAt > current.run.startedAt) latest.set(run.scenarioId, { bundle, run });
    }
  }
  return [...latest.values()].sort((a, b) => a.run.scenarioId.localeCompare(b.run.scenarioId, "en"));
}

function replayOfRun(run: EvalRunRecord): string | undefined {
  return str(record(record(run.input)?.criteria)?.replayOf);
}

/**
 * A replay run as a trace. Its question comes from the run (with the reading
 * position the replay used); its context is the original's, shown so the
 * annotator knows what the replay did not have.
 */
export function replayTraceFromRun(
  bundle: EvalBundle,
  run: EvalRunRecord,
  originals: ReadonlyMap<string, RealTrace>,
): ReplayTrace | undefined {
  const replayOf = replayOfRun(run);
  const base = evalTraceFromRun(bundle, run);
  const turn = base?.turns[0];
  if (!replayOf || !base || !turn) return undefined;
  const original = originals.get(replayOf);
  const meta = bundle.replay ?? {};
  const described = (key: string) => (typeof meta[key] === "string" ? (meta[key] as string) : "unknown");
  const bookTitle = original?.bookTitle ?? base.bookTitle;
  return {
    id: `replay:${bundle.name}:${run.id}`,
    source: "replay",
    replayOf,
    createdAt: run.startedAt,
    ...(original ? { askedAt: original.createdAt } : {}),
    scope: "book",
    ...(original?.bookId ? { bookId: original.bookId } : {}),
    ...(bookTitle ? { bookTitle } : {}),
    context: original?.context ?? [],
    query: original ? { ...turn.query, selections: original.query.selections } : turn.query,
    response: { answer: turn.answer, steps: turn.steps },
    provenance: {
      ...base.provenance,
      history: described("history"),
      profile: described("profile"),
      memories: described("memories"),
      position: described("position"),
    },
  };
}

// ── Sampling and reading order ──────────────────────────────────────────

/** mulberry32: a small seeded PRNG so a dataset's draw and order are reproducible. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Draws up to `perStratum` items from each stratum at random. Selection never
 * looks at an item's outcome, so the draw does not favor passes or failures.
 */
export function drawPerStratum<T>(
  items: readonly T[],
  stratum: (item: T) => string,
  perStratum: number,
  random: () => number,
): T[] {
  const groups = groupBy(items, stratum);
  return [...groups.keys()]
    .sort((a, b) => a.localeCompare(b, "en"))
    .flatMap((key) => shuffled(groups.get(key)!, random).slice(0, perStratum));
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = groups.get(k) ?? [];
    list.push(item);
    groups.set(k, list);
  }
  return groups;
}

/**
 * Round-robin over shuffled strata, so any prefix of the result is spread
 * across strata instead of being dominated by the largest one.
 */
export function interleaveStrata<T>(items: readonly T[], stratum: (item: T) => string, random: () => number): T[] {
  const groups = groupBy(items, stratum);
  const queues = shuffled(
    [...groups.keys()].sort((a, b) => a.localeCompare(b, "en")),
    random,
  ).map((key) => shuffled(groups.get(key)!, random));
  const out: T[] = [];
  while (queues.some((queue) => queue.length)) {
    for (const queue of queues) {
      const next = queue.shift();
      if (next !== undefined) out.push(next);
    }
  }
  return out;
}

/**
 * Strata for the reading order: one per library book, one for all threads
 * whose book has left the library, one for all global threads, one per eval
 * suite. Per-conversation strata would give every one-message global thread
 * the same weight as a book read for months.
 */
export function traceStratum(trace: Trace): string {
  if (trace.source === "eval") return `eval:${trace.suiteId}`;
  if (trace.source === "replay") return trace.bookId ? `real:book:${trace.bookId}` : "real:removed-book";
  if (trace.scope === "global") return "real:global";
  return trace.bookTitle ? `real:book:${trace.bookId ?? trace.conversationId}` : "real:removed-book";
}

/**
 * Where a trace sits in the reading order, in this order:
 * - current: the agent as it is now, fully recorded. Replays, eval runs, and
 *   real traces answered after the store began persisting tool steps.
 * - earlier: older real traces. A different agent (prompts and tools have
 *   changed since) and no tool steps, so a failure there cannot be traced to a
 *   cause; read them for situations the current block does not reach.
 * - superseded: originals a replay stands in for, the record of what the
 *   reader saw at the time.
 * - flagged: queries a text rule marked as not a real question.
 */
export type ReadingBlock = "current" | "earlier" | "superseded" | "flagged";

export const READING_BLOCKS: readonly ReadingBlock[] = ["current", "earlier", "superseded", "flagged"];

export function readingBlock(trace: Trace): ReadingBlock {
  if (trace.source !== "real") return "current";
  if (trace.signals.junk) return "flagged";
  if (trace.supersededBy) return "superseded";
  // `=== true`: datasets exported before schema 2 lack the field.
  return trace.stepsRecorded === true ? "current" : "earlier";
}

/**
 * Merges lists so each list's items are spread evenly over the result: item j
 * of a list of n lands near position (j + 0.5) / n. Any prefix then holds each
 * list in proportion to its size. Ties go to the earlier list.
 */
export function spreadEvenly<T>(lists: readonly (readonly T[])[]): T[] {
  return lists
    .flatMap((list, listIndex) => list.map((item, index) => ({ item, listIndex, key: (index + 0.5) / list.length })))
    .sort((a, b) => a.key - b.key || a.listIndex - b.listIndex)
    .map((entry) => entry.item);
}

/**
 * Breaks runs of more than `maxRun` items of one group: the nearest later item
 * of another group moves up to end the run. Items move only as far as the
 * next such item, so the order otherwise stands. A run can remain at the end
 * when no other group is left to break it.
 */
export function limitRuns<T>(items: readonly T[], groupOf: (item: T) => string, maxRun: number): T[] {
  const out = [...items];
  let run = 0;
  for (let index = 0; index < out.length; index++) {
    run = index > 0 && groupOf(out[index]!) === groupOf(out[index - 1]!) ? run + 1 : 1;
    if (run <= maxRun) continue;
    const group = groupOf(out[index]!);
    const breaker = out.findIndex((item, later) => later > index && groupOf(item) !== group);
    if (breaker < 0) break;
    out.splice(index, 0, ...out.splice(breaker, 1));
    run = 1;
  }
  return out;
}

/** Longest run of one book the current block allows: two keeps a dominant book (60% of a block) placeable. */
const MAX_BOOK_RUN = 2;

/** The book a trace is about, for keeping one book from running on; suites stand in for book-less eval runs. */
function bookOf(trace: Trace): string {
  if (trace.source === "eval") return trace.bookTitle ? `book:${trace.bookTitle}` : `suite:${trace.suiteId}`;
  if (trace.source === "real" && trace.scope === "global") return "global";
  return trace.bookTitle ? `book:${trace.bookTitle}` : `conversation:${trace.id}`;
}

const CURRENT_SOURCES: readonly Trace["source"][] = ["replay", "eval", "real"];

/**
 * The order to read the dataset in: the blocks of `readingBlock` one after
 * another. In the current block each source (replays, eval runs, real traces)
 * is spread evenly over the block, within a source the items alternate
 * across strata (book / suite), and no book runs on for more than two traces
 * (`limitRuns`): several eval suites read the same book as the replays. Strata are not spread proportionally across
 * sources: every eval suite has a couple of runs, so proportional strata
 * would bunch all suites' first runs together. Reading from the top and
 * stopping at saturation therefore reads a mixed sample of the current
 * system, never one book's run of questions.
 */
export function readingOrder(traces: readonly Trace[], random: () => number): Trace[] {
  const inBlock = (block: ReadingBlock) => traces.filter((trace) => readingBlock(trace) === block);
  const current = inBlock("current");
  return [
    ...limitRuns(
      spreadEvenly(
        CURRENT_SOURCES.map((source) =>
          interleaveStrata(
            current.filter((trace) => trace.source === source),
            traceStratum,
            random,
          ),
        ),
      ),
      bookOf,
      MAX_BOOK_RUN,
    ),
    ...interleaveStrata(inBlock("earlier"), traceStratum, random),
    ...inBlock("superseded"),
    ...inBlock("flagged"),
  ];
}
