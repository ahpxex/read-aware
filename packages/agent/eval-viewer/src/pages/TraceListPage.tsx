import { useMemo } from "react";
import { TraceFilterBar } from "../components/trace/TraceFilterBar";
import { TraceProgress } from "../components/trace/TraceProgress";
import { hrefOf, navigate, type Route } from "../routing";
import type { AnnotationStore } from "../traces/annotation-store";
import type { TraceDataset, TraceDatasetListing } from "../traces/api";
import {
  SOURCE_LABELS,
  filterFromParams,
  filterToParams,
  matchesFilter,
  progressOf,
  stateOf,
  type TraceFilter,
} from "../traces/queue";
import { useAnnotations } from "../traces/use-trace-workspace";
import { ANNOTATE_PATH } from "../traces/use-trace-annotation";
import type { AnnotationState } from "../../../src/evals/trace-annotations";
import type { Trace } from "../../../src/evals/trace-dataset";

export const LIST_PATH = "/traces/all";

const STATE_TEXT: Record<AnnotationState, { label: string; className: string }> = {
  open: { label: "", className: "" },
  "needs-note": { label: "不通过 · 缺原因", className: "text-[var(--fail)]" },
  deferred: { label: "待定", className: "text-[var(--err)]" },
  done: { label: "", className: "" },
  excluded: { label: "已排除", className: "text-[var(--subtle)]" },
};

function questionOf(trace: Trace): string {
  return trace.source === "eval" ? (trace.turns[0]?.query.text ?? "") : trace.query.text;
}

/** Every trace in reading order with its label and note: the overview, and the open codes to cluster later. */
export function TraceListPage({
  route,
  datasets,
  dataset,
  store,
}: {
  route: Route;
  datasets: TraceDatasetListing[];
  dataset: TraceDataset;
  store: AnnotationStore;
}) {
  const snapshot = useAnnotations(store);
  const lookup = (id: string) => snapshot.annotations.get(id);
  const paramString = route.params.toString();
  const filter = useMemo(() => filterFromParams(new URLSearchParams(paramString)), [paramString]);
  const rows = dataset.traces.filter((trace) => matchesFilter(trace, filter, lookup));
  const progress = useMemo(() => progressOf(dataset.traces, (id) => snapshot.annotations.get(id)), [dataset, snapshot]);

  const setFilter = (next: TraceFilter) => navigate(LIST_PATH, filterToParams(next, route.params), { replace: true });
  const annotateHref = (id: string) => {
    const params = new URLSearchParams(route.params);
    params.set("trace", id);
    return hrefOf(ANNOTATE_PATH, params);
  };

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-baseline gap-x-4 gap-y-2">
        <h1 className="m-0 text-xl font-semibold">全部 trace</h1>
        <span className="text-xs text-[var(--muted)]">按阅读顺序；点一行去标注。</span>
        <a className="ml-auto text-xs text-[var(--accent)]" href={hrefOf(ANNOTATE_PATH, route.params)}>
          ← 回到标注
        </a>
      </div>
      <div className="mb-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <TraceFilterBar
          filter={filter}
          onChange={setFilter}
          datasets={datasets}
          datasetId={dataset.id}
          onDataset={(id) => navigate(LIST_PATH, new URLSearchParams({ dataset: id }))}
          search
        />
        <TraceProgress progress={progress} />
      </div>
      <p className="mb-2 text-xs text-[var(--muted)]">{rows.length} 条</p>
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr className="border-b border-[var(--border)] text-left text-[11px] text-[var(--subtle)]">
            <th className="py-2 pr-3 font-normal">#</th>
            <th className="py-2 pr-3 font-normal">来源</th>
            <th className="py-2 pr-3 font-normal">书</th>
            <th className="py-2 pr-3 font-normal">问题</th>
            <th className="py-2 pr-3 font-normal">判断</th>
            <th className="py-2 font-normal">备注</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((trace) => {
            const annotation = snapshot.annotations.get(trace.id);
            const state = stateOf(trace, lookup);
            const verdict =
              state === "done"
                ? annotation?.verdict === "fail"
                  ? { label: "不通过", className: "text-[var(--fail)]" }
                  : { label: "通过", className: "text-[var(--ok)]" }
                : STATE_TEXT[state];
            return (
              <tr key={trace.id} className="border-b border-[var(--border)] align-top hover:bg-[var(--surface)]">
                <td className="py-2 pr-3 font-mono text-[11px] text-[var(--subtle)]">
                  <a href={annotateHref(trace.id)}>{trace.order}</a>
                </td>
                <td className="py-2 pr-3 whitespace-nowrap text-[var(--muted)]">{SOURCE_LABELS[trace.source]}</td>
                <td className="max-w-[180px] truncate py-2 pr-3 text-[var(--muted)]">
                  {trace.bookTitle ?? (trace.source === "eval" ? trace.suiteId : "全局")}
                </td>
                <td className="max-w-[420px] py-2 pr-3">
                  <a className="line-clamp-2 hover:text-[var(--accent)]" href={annotateHref(trace.id)}>
                    {questionOf(trace) || "（空消息）"}
                  </a>
                </td>
                <td className={`py-2 pr-3 whitespace-nowrap ${verdict.className}`}>{verdict.label}</td>
                <td className="max-w-[360px] py-2 whitespace-pre-wrap text-[var(--muted)]">{annotation?.note}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
