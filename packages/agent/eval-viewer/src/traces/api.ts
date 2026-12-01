/** The traces route group of the data server (server/traces-api.ts). */
import type { TraceDataset, TraceDatasetListing } from "../../../src/evals/trace-annotation-store";
import type { TraceAnnotation, TraceAnnotationFile, TraceAnnotationInput } from "../../../src/evals/trace-annotations";
import { get, requestJson } from "../api";

export type { TraceDataset, TraceDatasetListing };

export const fetchTraceDatasets = () => get<TraceDatasetListing[]>("/api/traces/datasets");

export const fetchTraceDataset = (id: string) => get<TraceDataset>(`/api/traces/datasets/${encodeURIComponent(id)}`);

export const fetchTraceAnnotations = () => get<TraceAnnotationFile>("/api/traces/annotations");

export async function saveTraceAnnotation(
  datasetId: string,
  input: TraceAnnotationInput,
  options: { keepalive: boolean },
): Promise<TraceAnnotation | null> {
  const { annotation } = await requestJson<{ annotation: TraceAnnotation | null }>("/api/traces/annotations", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ datasetId, ...input }),
    keepalive: options.keepalive,
  });
  return annotation;
}
