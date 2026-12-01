import { EmptyState, InlineError } from "@read-aware/ui";
import type { Route } from "../routing";
import { useTraceWorkspace } from "../traces/use-trace-workspace";
import { LIST_PATH, TraceListPage } from "./TraceListPage";
import { TraceAnnotatePage } from "./TraceAnnotatePage";

/** The 错误分析 pages share one loaded dataset and annotation store, held here above both. */
export function TracesSection({ route }: { route: Route }) {
  const workspace = useTraceWorkspace(route.params.get("dataset") ?? undefined);
  if (workspace.status === "loading") return <div className="py-12 text-[var(--subtle)]">加载 trace 数据集…</div>;
  if (workspace.status === "error")
    return (
      <InlineError title="读不到 trace 数据集" onRetry={workspace.retry}>
        {workspace.error}
      </InlineError>
    );
  if (workspace.status === "empty")
    return (
      <EmptyState
        title="还没有 trace 数据集"
        description="在仓库根目录运行 bun run eval:traces 导出一份，再刷新这一页。"
      />
    );
  const props = { route, datasets: workspace.datasets, dataset: workspace.dataset, store: workspace.store };
  return route.path === LIST_PATH ? (
    <TraceListPage {...props} />
  ) : (
    <TraceAnnotatePage {...props} byId={workspace.byId} />
  );
}
