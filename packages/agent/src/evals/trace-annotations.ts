/**
 * Open-coding annotations on trace datasets (the Analyze step of error
 * analysis): for each trace, a binary judgment, a free note on the first
 * failure seen, or an exclusion when the trace cannot be judged at all.
 *
 * Annotations are keyed by trace id, which stays stable across re-exports
 * (`trace-dataset.ts`), and live in one file beside the datasets. They are
 * irreplaceable human work: nothing here drops an annotation because its trace
 * is missing from the dataset at hand, since a later export or replay bundle
 * can bring it back.
 *
 * This module is pure and shared by the viewer and its server;
 * `trace-annotation-store.ts` does the IO.
 */
import type { Trace } from "./trace-dataset";

/**
 * 1: verdict, note, exclusion. Failure-mode tags from axial coding are a
 * later, additive version.
 */
export const TRACE_ANNOTATION_SCHEMA_VERSION = 1;

/** Binary on purpose (no scale): defer marks a trace the annotator cannot judge yet. */
export type TraceVerdict = "pass" | "fail" | "defer";

export const TRACE_VERDICTS: readonly TraceVerdict[] = ["pass", "fail", "defer"];

/**
 * Why a trace cannot be judged, by source: a replay whose question depended on
 * what it lacked (the previous turn, a tool the host does not provide), an
 * eval scenario that does not test what it claims, or a real query that was
 * not a question.
 */
export type TraceExclusion = "invalid-replay" | "invalid-scenario" | "not-a-question";

const EXCLUSIONS: readonly TraceExclusion[] = ["invalid-replay", "invalid-scenario", "not-a-question"];

export function exclusionFor(source: Trace["source"]): TraceExclusion {
  if (source === "replay") return "invalid-replay";
  if (source === "eval") return "invalid-scenario";
  return "not-a-question";
}

export interface TraceAnnotation {
  traceId: string;
  verdict?: TraceVerdict;
  /** The open code: what went wrong first, in the annotator's words. */
  note: string;
  exclusion?: TraceExclusion;
  updatedAt: string;
}

export interface TraceAnnotationInput {
  traceId: string;
  verdict?: TraceVerdict;
  note?: string;
  exclusion?: TraceExclusion;
}

export interface TraceAnnotationFile {
  schemaVersion: typeof TRACE_ANNOTATION_SCHEMA_VERSION;
  annotations: Record<string, TraceAnnotation>;
}

export const NOTE_MAX_CHARS = 20_000;

export class TraceAnnotationError extends Error {}

/** Validates untrusted input (a request body, a file entry) into the stored shape, without the timestamp. */
export function normalizeTraceAnnotationInput(value: unknown): Omit<TraceAnnotation, "updatedAt"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TraceAnnotationError("not an object");
  const input = value as Record<string, unknown>;
  if (typeof input.traceId !== "string" || !input.traceId.trim()) throw new TraceAnnotationError("traceId is required");
  if (input.verdict !== undefined && !TRACE_VERDICTS.includes(input.verdict as TraceVerdict))
    throw new TraceAnnotationError(`unknown verdict ${JSON.stringify(input.verdict)}`);
  if (input.exclusion !== undefined && !EXCLUSIONS.includes(input.exclusion as TraceExclusion))
    throw new TraceAnnotationError(`unknown exclusion ${JSON.stringify(input.exclusion)}`);
  if (input.note !== undefined && typeof input.note !== "string") throw new TraceAnnotationError("note must be text");
  const note = (input.note as string | undefined) ?? "";
  if (note.length > NOTE_MAX_CHARS) throw new TraceAnnotationError("note is too long");
  return {
    traceId: input.traceId,
    ...(input.verdict === undefined ? {} : { verdict: input.verdict as TraceVerdict }),
    note,
    ...(input.exclusion === undefined ? {} : { exclusion: input.exclusion as TraceExclusion }),
  };
}

/** Nothing recorded: saving it removes the entry. */
export function isEmptyAnnotation(annotation: Pick<TraceAnnotation, "verdict" | "note" | "exclusion">): boolean {
  return !annotation.verdict && !annotation.note.trim() && !annotation.exclusion;
}

/**
 * Where a trace stands for the annotator:
 * - open: nothing decided yet (a note alone is a draft)
 * - needs-note: failed without saying why; open coding needs the why
 * - deferred: set aside to judge later
 * - done: passed, or failed with a note
 * - excluded: cannot be judged
 */
export type AnnotationState = "open" | "needs-note" | "deferred" | "done" | "excluded";

export function annotationState(
  annotation: Pick<TraceAnnotation, "verdict" | "note" | "exclusion"> | undefined,
): AnnotationState {
  if (!annotation) return "open";
  if (annotation.exclusion) return "excluded";
  if (annotation.verdict === "fail") return annotation.note.trim() ? "done" : "needs-note";
  if (annotation.verdict === "defer") return "deferred";
  if (annotation.verdict === "pass") return "done";
  return "open";
}

/** Settled traces need no more work in this pass; open, needs-note and deferred ones do. */
export function isSettled(state: AnnotationState): boolean {
  return state === "done" || state === "excluded";
}

/** Reads a parsed annotation file, rejecting anything that is not one (a hand edit gone wrong must not be overwritten). */
export function parseTraceAnnotationFile(value: unknown): TraceAnnotationFile {
  const file = value as Partial<TraceAnnotationFile> | undefined;
  if (
    !file ||
    file.schemaVersion !== TRACE_ANNOTATION_SCHEMA_VERSION ||
    !file.annotations ||
    typeof file.annotations !== "object" ||
    Array.isArray(file.annotations)
  )
    throw new TraceAnnotationError("not a trace annotation file");
  const annotations: Record<string, TraceAnnotation> = {};
  for (const [id, entry] of Object.entries(file.annotations)) {
    const normalized = normalizeTraceAnnotationInput(entry);
    const updatedAt = (entry as { updatedAt?: unknown }).updatedAt;
    if (normalized.traceId !== id || typeof updatedAt !== "string")
      throw new TraceAnnotationError(`annotation ${id} does not match its key`);
    annotations[id] = { ...normalized, updatedAt };
  }
  return { schemaVersion: TRACE_ANNOTATION_SCHEMA_VERSION, annotations };
}
