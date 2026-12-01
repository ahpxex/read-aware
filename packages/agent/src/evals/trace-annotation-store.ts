/**
 * File IO for trace datasets and their annotations, under one traces root
 * (`.eval/traces` by default):
 *
 *   <root>/<dataset-id>/manifest.json, traces.jsonl   written by `eval:traces`
 *   <root>/annotations.json                            written here
 *
 * Saves to the annotation file are serialized per file and written atomically
 * (temp file, then rename): an annotator moving quickly fires overlapping
 * saves, and a lost read-modify-write would silently drop a label.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TRACE_ANNOTATION_SCHEMA_VERSION,
  isEmptyAnnotation,
  normalizeTraceAnnotationInput,
  parseTraceAnnotationFile,
  type TraceAnnotation,
  type TraceAnnotationFile,
} from "./trace-annotations";
import type { Trace } from "./trace-dataset";

export const TRACE_ANNOTATIONS_FILE = "annotations.json";

/** Dataset ids are directory names `eval:traces` makes; anything else never reaches the filesystem. */
const DATASET_ID = /^[A-Za-z0-9._-]+$/;

export function isTraceDatasetId(id: string): boolean {
  return DATASET_ID.test(id) && id !== "." && id !== "..";
}

export interface TraceDatasetListing {
  id: string;
  exportedAt?: string;
  schemaVersion?: number;
  /** Trace counts per reading block (schema 2) or undefined for older exports. */
  blocks?: Record<string, number>;
  traces: number;
}

/** One dataset line: the trace and its 1-based place in the reading order. */
export type OrderedTrace = Trace & { order: number };

export interface TraceDataset {
  id: string;
  manifest: Record<string, unknown>;
  traces: OrderedTrace[];
}

async function readJsonFile(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

export async function listTraceDatasets(root: string): Promise<TraceDatasetListing[]> {
  if (!existsSync(root)) return [];
  const listings: TraceDatasetListing[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !isTraceDatasetId(entry.name)) continue;
    const manifestPath = join(root, entry.name, "manifest.json");
    if (!existsSync(manifestPath) || !existsSync(join(root, entry.name, "traces.jsonl"))) continue;
    const manifest = (await readJsonFile(manifestPath)) as {
      exportedAt?: string;
      schemaVersion?: number;
      blocks?: Record<string, number>;
      real?: { traces?: number };
      replay?: { traces?: number };
      eval?: { traces?: number };
    };
    listings.push({
      id: entry.name,
      ...(manifest.exportedAt ? { exportedAt: manifest.exportedAt } : {}),
      ...(manifest.schemaVersion ? { schemaVersion: manifest.schemaVersion } : {}),
      ...(manifest.blocks ? { blocks: manifest.blocks } : {}),
      traces: (manifest.real?.traces ?? 0) + (manifest.replay?.traces ?? 0) + (manifest.eval?.traces ?? 0),
    });
  }
  return listings.sort((a, b) => (b.exportedAt ?? b.id).localeCompare(a.exportedAt ?? a.id));
}

export async function readTraceDataset(root: string, id: string): Promise<TraceDataset | undefined> {
  if (!isTraceDatasetId(id)) return undefined;
  const directory = join(root, id);
  if (!existsSync(join(directory, "manifest.json")) || !existsSync(join(directory, "traces.jsonl"))) return undefined;
  const manifest = (await readJsonFile(join(directory, "manifest.json"))) as Record<string, unknown>;
  const traces = (await readFile(join(directory, "traces.jsonl"), "utf8"))
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as OrderedTrace)
    .sort((a, b) => a.order - b.order);
  return { id, manifest, traces };
}

export async function readTraceAnnotations(root: string): Promise<TraceAnnotationFile> {
  try {
    return parseTraceAnnotationFile(await readJsonFile(join(root, TRACE_ANNOTATIONS_FILE)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { schemaVersion: TRACE_ANNOTATION_SCHEMA_VERSION, annotations: {} };
    throw error;
  }
}

const pendingWrites = new Map<string, Promise<unknown>>();

/** Runs `task` after every earlier task on the same path has settled. */
function serialized<T>(path: string, task: () => Promise<T>): Promise<T> {
  const previous = pendingWrites.get(path) ?? Promise.resolve();
  // A failed earlier save is reported to its own caller; the next one still runs.
  const next = previous.catch(() => undefined).then(task);
  pendingWrites.set(path, next);
  // Forget the chain once it drains so the map does not grow with every save.
  void next
    .catch(() => undefined)
    .then(() => {
      if (pendingWrites.get(path) === next) pendingWrites.delete(path);
    });
  return next;
}

/**
 * Replaces one trace's annotation (an empty one removes the entry) and returns
 * what was stored, or null when the entry was removed. Other entries are
 * untouched, including ones whose traces no dataset holds right now.
 */
export async function saveTraceAnnotation(root: string, input: unknown): Promise<TraceAnnotation | null> {
  const normalized = normalizeTraceAnnotationInput(input);
  const path = join(root, TRACE_ANNOTATIONS_FILE);
  return serialized(path, async () => {
    const file = await readTraceAnnotations(root);
    let saved: TraceAnnotation | null = null;
    if (isEmptyAnnotation(normalized)) delete file.annotations[normalized.traceId];
    else {
      saved = { ...normalized, updatedAt: new Date().toISOString() };
      file.annotations[normalized.traceId] = saved;
    }
    await mkdir(root, { recursive: true });
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(file, null, 2)}\n`, "utf8");
    await rename(temporary, path);
    return saved;
  });
}
