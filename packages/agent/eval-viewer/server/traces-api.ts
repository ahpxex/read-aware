/**
 * Trace datasets and their open-coding annotations (the 错误分析 pages):
 *
 *   GET /api/traces/datasets              exports under the traces root, newest first
 *   GET /api/traces/datasets/:id          one export, in reading order
 *   GET /api/traces/annotations           every annotation, keyed by trace id
 *   PUT /api/traces/annotations           save one trace's annotation ({ datasetId, traceId, ... })
 *
 * A save names the dataset it was made in and must hit a trace that dataset
 * holds, so a stale or mistyped id never lands in the file. Reading never
 * prunes: annotations of traces outside the current dataset stay.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { TraceAnnotationError } from "../../src/evals/trace-annotations";
import {
  isTraceDatasetId,
  listTraceDatasets,
  readTraceAnnotations,
  readTraceDataset,
  saveTraceAnnotation,
} from "../../src/evals/trace-annotation-store";
import { readRequestJson, sendJson, type ApiHandler } from "./http";

export function tracesApi(root: string): ApiHandler {
  // A dataset is several MB of JSON; saves only need its ids, re-read when the export changes.
  const idCache = new Map<string, { stamp: string; ids: Set<string> }>();
  async function traceIds(datasetId: string): Promise<Set<string> | undefined> {
    if (!isTraceDatasetId(datasetId)) return undefined;
    let stamp: string;
    try {
      const stat = statSync(join(root, datasetId, "traces.jsonl"));
      stamp = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return undefined;
    }
    const cached = idCache.get(datasetId);
    if (cached?.stamp === stamp) return cached.ids;
    const dataset = await readTraceDataset(root, datasetId);
    if (!dataset) return undefined;
    const ids = new Set(dataset.traces.map((trace) => trace.id));
    idCache.set(datasetId, { stamp, ids });
    return ids;
  }

  return async (req, res, url) => {
    if (!url.pathname.startsWith("/api/traces/")) return false;
    if (url.pathname === "/api/traces/datasets" && req.method === "GET") {
      sendJson(res, await listTraceDatasets(root));
      return true;
    }
    const datasetMatch = url.pathname.match(/^\/api\/traces\/datasets\/([^/]+)$/);
    if (datasetMatch && req.method === "GET") {
      const dataset = await readTraceDataset(root, decodeURIComponent(datasetMatch[1]!));
      if (!dataset) sendJson(res, { error: "dataset not found" }, 404);
      else sendJson(res, dataset);
      return true;
    }
    if (url.pathname === "/api/traces/annotations" && req.method === "GET") {
      sendJson(res, await readTraceAnnotations(root));
      return true;
    }
    if (url.pathname === "/api/traces/annotations" && req.method === "PUT") {
      const body = (await readRequestJson(req)) as { datasetId?: unknown; traceId?: unknown };
      const ids = typeof body.datasetId === "string" ? await traceIds(body.datasetId) : undefined;
      if (!ids) {
        sendJson(res, { error: "dataset not found" }, 404);
        return true;
      }
      if (typeof body.traceId !== "string" || !ids.has(body.traceId)) {
        sendJson(res, { error: "trace not found in this dataset" }, 404);
        return true;
      }
      const { datasetId: _datasetId, ...input } = body;
      try {
        sendJson(res, { annotation: await saveTraceAnnotation(root, input) });
      } catch (error) {
        if (!(error instanceof TraceAnnotationError)) throw error;
        sendJson(res, { error: error.message }, 400);
      }
      return true;
    }
    sendJson(res, { error: "unknown endpoint" }, 404);
    return true;
  };
}
