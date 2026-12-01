/**
 * Loads what the 错误分析 pages share: the dataset listing, one dataset in
 * reading order, and the annotations behind an `AnnotationStore`. Lives in
 * the traces section (above the annotate and list pages), so moving between
 * the pages neither refetches several MB nor drops unsaved edits.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AnnotationStore, type AnnotationSnapshot } from "./annotation-store";
import {
  fetchTraceAnnotations,
  fetchTraceDataset,
  fetchTraceDatasets,
  saveTraceAnnotation,
  type TraceDataset,
  type TraceDatasetListing,
} from "./api";
import type { OrderedTrace } from "./queue";

export type TraceWorkspace =
  | { status: "loading" }
  | { status: "error"; error: string; retry: () => void }
  | { status: "empty" }
  | {
      status: "ready";
      datasets: TraceDatasetListing[];
      dataset: TraceDataset;
      byId: ReadonlyMap<string, OrderedTrace>;
      store: AnnotationStore;
    };

interface Loaded {
  datasets: TraceDatasetListing[];
  dataset: TraceDataset;
  store: AnnotationStore;
}

/** `datasetId` undefined: the newest export. */
export function useTraceWorkspace(datasetId: string | undefined): TraceWorkspace {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    void (async () => {
      try {
        const datasets = await fetchTraceDatasets();
        const id = datasetId ?? datasets[0]?.id;
        if (!id) {
          if (!cancelled) setEmpty(true);
          return;
        }
        const [dataset, annotations] = await Promise.all([fetchTraceDataset(id), fetchTraceAnnotations()]);
        if (cancelled) return;
        const store = new AnnotationStore(annotations.annotations, (input, options) =>
          saveTraceAnnotation(dataset.id, input, options),
        );
        setEmpty(false);
        setLoaded({ datasets, dataset, store });
      } catch (cause) {
        console.error("[traces] loading the dataset failed", cause);
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [datasetId, attempt]);

  // Unsaved edits go out when the page is hidden or closed; keepalive lets them outlive the page.
  const store = loaded?.store;
  useEffect(() => {
    if (!store) return;
    const onHide = () => {
      if (document.visibilityState === "hidden") store.flush(true);
    };
    const onUnload = () => store.flush(true);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onUnload);
      store.flush(true);
    };
  }, [store]);

  const byId = useMemo(() => new Map((loaded?.dataset.traces ?? []).map((trace) => [trace.id, trace])), [loaded]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  if (error) return { status: "error", error, retry };
  if (empty) return { status: "empty" };
  if (!loaded || (datasetId && loaded.dataset.id !== datasetId)) return { status: "loading" };
  return { status: "ready", ...loaded, byId };
}

const EMPTY_SNAPSHOT: AnnotationSnapshot = { annotations: new Map(), status: new Map(), errors: new Map() };

/** The store's current annotations and save states; re-renders on every edit and save. */
export function useAnnotations(store: AnnotationStore | undefined): AnnotationSnapshot {
  return useSyncExternalStore(store?.subscribe ?? noopSubscribe, store?.getSnapshot ?? (() => EMPTY_SNAPSHOT));
}

function noopSubscribe(): () => void {
  return () => {};
}
