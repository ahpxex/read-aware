import { Button, Kbd } from "@read-aware/ui";
import { useEffect } from "react";
import { AnnotationPanel } from "../components/trace/AnnotationPanel";
import { TraceFilterBar } from "../components/trace/TraceFilterBar";
import { TraceProgress } from "../components/trace/TraceProgress";
import { TraceView } from "../components/trace/TraceView";
import { hrefOf, navigate, type Route } from "../routing";
import type { AnnotationStore } from "../traces/annotation-store";
import type { TraceDataset, TraceDatasetListing } from "../traces/api";
import { filterToParams, type OrderedTrace, type TraceFilter } from "../traces/queue";
import { useAnnotationKeys } from "../traces/use-annotation-keys";
import { ANNOTATE_PATH, useTraceAnnotation } from "../traces/use-trace-annotation";

export function TraceAnnotatePage({
  route,
  datasets,
  dataset,
  byId,
  store,
}: {
  route: Route;
  datasets: TraceDatasetListing[];
  dataset: TraceDataset;
  byId: ReadonlyMap<string, OrderedTrace>;
  store: AnnotationStore;
}) {
  const view = useTraceAnnotation({ route, traces: dataset.traces, byId, store });
  const { current } = view;

  useAnnotationKeys(
    {
      next: view.goNext,
      previous: view.goPrevious,
      pass: () => view.setVerdict("pass"),
      fail: () => view.setVerdict("fail"),
      defer: () => view.setVerdict("defer"),
      toggleExclusion: view.toggleExclusion,
      focusNote: view.focusNote,
      submitNote: view.submitNote,
    },
    !!current,
  );

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [current?.id]);

  const setFilter = (filter: TraceFilter) =>
    navigate(ANNOTATE_PATH, filterToParams(filter, route.params), { replace: true });
  const setDataset = (id: string) => navigate(ANNOTATE_PATH, new URLSearchParams({ dataset: id }));

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-baseline gap-x-4 gap-y-2">
        <h1 className="m-0 text-xl font-semibold">标注 trace</h1>
        <span className="text-xs text-[var(--muted)]">
          开放编码：每条判断通过与否，不通过就写下第一个出问题的地方。
        </span>
        <a className="ml-auto text-xs text-[var(--accent)]" href={hrefOf("/traces/all", route.params)}>
          全部 trace 与备注 →
        </a>
      </div>
      <div className="mb-6">
        <TraceFilterBar
          filter={view.filter}
          onChange={setFilter}
          datasets={datasets}
          datasetId={dataset.id}
          onDataset={setDataset}
          search
        />
      </div>
      {!current ? (
        <p className="py-12 text-sm text-[var(--subtle)]">没有符合筛选的 trace。</p>
      ) : (
        <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 max-w-[880px]">
            <TraceView
              key={current.id}
              trace={current}
              original={view.original}
              traceHref={(id) => hrefOf(ANNOTATE_PATH, withTrace(route.params, id))}
            />
          </div>
          <aside className="grid gap-6 lg:sticky lg:top-6 max-lg:border-t max-lg:border-[var(--border)] max-lg:pt-6">
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={!view.previous}
                onClick={view.goPrevious}
                aria-label="上一条"
              >
                ← <Kbd className="bg-transparent">K</Kbd>
              </Button>
              <span className="flex-1 text-center text-xs text-[var(--muted)]">
                {view.position && view.position.index >= 0
                  ? `第 ${view.position.index + 1} / ${view.position.count} 条`
                  : `已不在筛选内 · 共 ${view.position?.count ?? 0} 条`}
              </span>
              <Button variant="outline" size="sm" disabled={!view.next} onClick={view.goNext} aria-label="下一条">
                <Kbd className="bg-transparent">J</Kbd> →
              </Button>
            </div>
            <AnnotationPanel
              ref={view.noteRef}
              trace={current}
              annotation={view.annotation}
              saveStatus={view.saveStatus}
              saveError={view.saveError}
              noteMissing={view.noteMissing}
              onVerdict={view.setVerdict}
              onNote={view.setNote}
              onExclusion={view.setExclusion}
              onRetry={view.retry}
            />
            <div className="border-t border-[var(--border)] pt-5">
              <TraceProgress progress={view.progress} />
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

function withTrace(params: URLSearchParams, id: string): URLSearchParams {
  const next = new URLSearchParams(params);
  next.set("trace", id);
  return next;
}
