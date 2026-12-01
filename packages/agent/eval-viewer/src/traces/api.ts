/** The traces route group of the data server (server/traces-api.ts). */
import type { TraceDataset, TraceDatasetListing } from "../../../src/evals/trace-annotation-store";
import type { TraceAnnotation, TraceAnnotationFile, TraceAnnotationInput } from "../../../src/evals/trace-annotations";
import { get, requestJson } from "../api";

export type { TraceDataset, TraceDatasetListing };

export const fetchTraceDatasets = () => get<TraceDatasetListing[]>("/api/traces/datasets");

export const fetchTraceDataset = (id: string) => get<TraceDataset>(`/api/traces/datasets/${encodeURIComponent(id)}`);

export const fetchTraceAnnotations = () => get<TraceAnnotationFile>("/api/traces/annotations");

/** Small enough that a few saves in flight stay under the browser's 64 KB keepalive budget (CJK is 3 bytes a char). */
const KEEPALIVE_MAX_CHARS = 4_000;

export async function saveTraceAnnotation(
  datasetId: string,
  input: TraceAnnotationInput,
  options: { keepalive: boolean },
): Promise<TraceAnnotation | null> {
  const body = JSON.stringify({ datasetId, ...input });
  const { annotation } = await requestJson<{ annotation: TraceAnnotation | null }>("/api/traces/annotations", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body,
    // keepalive lets a save outlive a tab closed right after a keypress. Browsers cap keepalive
    // bodies at 64 KB across in-flight requests, so a long note goes without unless the page is closing.
    keepalive: options.keepalive || body.length < KEEPALIVE_MAX_CHARS,
  });
  return annotation;
}
