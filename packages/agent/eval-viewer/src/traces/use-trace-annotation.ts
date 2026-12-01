/**
 * Orchestrates the annotating page: which trace is open (the `trace` URL
 * parameter, or the resume point), its neighbors under the filter, the edits,
 * and the rule that a failure needs its note before moving on.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { exclusionFor, type TraceExclusion, type TraceVerdict } from "../../../src/evals/trace-annotations";
import type { RealTrace } from "../../../src/evals/trace-dataset";
import { navigate, type Route } from "../routing";
import type { AnnotationStore } from "./annotation-store";
import {
  filterFromParams,
  matchesFilter,
  neighbor,
  progressOf,
  resumePoint,
  stateOf,
  type OrderedTrace,
} from "./queue";
import { useAnnotations } from "./use-trace-workspace";

export const ANNOTATE_PATH = "/traces";

export function useTraceAnnotation({
  route,
  traces,
  byId,
  store,
}: {
  route: Route;
  traces: readonly OrderedTrace[];
  byId: ReadonlyMap<string, OrderedTrace>;
  store: AnnotationStore;
}) {
  const snapshot = useAnnotations(store);
  const lookup = useCallback((id: string) => snapshot.annotations.get(id), [snapshot]);
  const paramString = route.params.toString();
  const filter = useMemo(() => filterFromParams(new URLSearchParams(paramString)), [paramString]);
  const matches = useCallback((trace: OrderedTrace) => matchesFilter(trace, filter, lookup), [filter, lookup]);

  const traceId = route.params.get("trace");
  const current = traceId ? byId.get(traceId) : undefined;

  // No trace named (or one this dataset lacks): open the resume point. Read once per arrival, not on every edit.
  const lookupRef = useRef(lookup);
  useLayoutEffect(() => {
    lookupRef.current = lookup;
  });
  useEffect(() => {
    if (current) return;
    const target = resumePoint(traces, (trace) => matchesFilter(trace, filter, lookupRef.current), lookupRef.current);
    if (!target) return;
    const params = new URLSearchParams(paramString);
    params.set("trace", target.id);
    navigate(ANNOTATE_PATH, params, { replace: true });
  }, [current, traces, filter, paramString]);

  const [noteMissing, setNoteMissing] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setNoteMissing(false), [current?.id]);

  const next = current ? neighbor(traces, current, 1, matches) : undefined;
  const previous = current ? neighbor(traces, current, -1, matches) : undefined;
  const filtered = useMemo(() => traces.filter(matches), [traces, matches]);
  const progress = useMemo(() => progressOf(traces, lookup), [traces, lookup]);

  const goTo = useCallback(
    (trace: OrderedTrace | undefined) => {
      if (!trace) return;
      store.flush();
      const params = new URLSearchParams(paramString);
      params.set("trace", trace.id);
      navigate(ANNOTATE_PATH, params);
    },
    [store, paramString],
  );

  const focusNote = useCallback(() => {
    noteRef.current?.focus();
  }, []);

  const goNext = useCallback(() => {
    if (current && stateOf(current, lookup) === "needs-note") {
      setNoteMissing(true);
      focusNote();
      return;
    }
    goTo(next);
  }, [current, lookup, next, goTo, focusNote]);

  const setVerdict = useCallback(
    (verdict: TraceVerdict) => {
      if (!current || lookup(current.id)?.exclusion) return;
      // Choosing the active verdict again clears it.
      store.edit(current.id, { verdict: lookup(current.id)?.verdict === verdict ? undefined : verdict });
      if (verdict === "fail") focusNote();
    },
    [current, lookup, store, focusNote],
  );

  const setNote = useCallback((note: string) => current && store.edit(current.id, { note }), [current, store]);

  const setExclusion = useCallback(
    (exclusion: TraceExclusion | undefined) => current && store.edit(current.id, { exclusion }),
    [current, store],
  );

  const toggleExclusion = useCallback(() => {
    if (!current) return;
    setExclusion(lookup(current.id)?.exclusion ? undefined : exclusionFor(current.source));
  }, [current, lookup, setExclusion]);

  const original = current?.source === "replay" ? (byId.get(current.replayOf) as RealTrace | undefined) : undefined;

  return {
    filter,
    current,
    original,
    annotation: current ? snapshot.annotations.get(current.id) : undefined,
    saveStatus: current ? snapshot.status.get(current.id) : undefined,
    saveError: current ? snapshot.errors.get(current.id) : undefined,
    noteMissing,
    noteRef,
    next,
    previous,
    position: current ? { index: filtered.indexOf(current), count: filtered.length } : undefined,
    progress,
    goNext,
    goPrevious: () => goTo(previous),
    setVerdict,
    setNote,
    setExclusion,
    toggleExclusion,
    focusNote,
    retry: () => current && store.retry(current.id),
    submitNote: () => {
      noteRef.current?.blur();
      goNext();
    },
  };
}
