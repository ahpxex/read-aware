import { Progress } from "@read-aware/ui";
import { BLOCK_LABELS, OPEN_CODING_FAILURE_TARGET, type Progress as QueueProgress } from "../../traces/queue";

/** How far open coding has come: per reading block, and toward the book's stopping rule. */
export function TraceProgress({ progress }: { progress: QueueProgress }) {
  return (
    <section aria-label="进度" className="grid gap-3 text-xs">
      {progress.blocks.map((block) => (
        <Progress
          key={block.block}
          size="sm"
          value={block.settled}
          max={block.total}
          label={`${BLOCK_LABELS[block.block]} · 已标 ${block.settled} / ${block.total}`}
        />
      ))}
      <p className="m-0 text-[var(--muted)]">
        已写下原因的失败 <span className="font-mono text-[var(--fg)]">{progress.failures}</span>
        {progress.failures < OPEN_CODING_FAILURE_TARGET
          ? `，到 ${OPEN_CODING_FAILURE_TARGET} 条且不再出现新问题时，就可以开始归类。`
          : "，已够开始归类；如果最近还在出现新问题，就再标一些。"}
        {progress.deferred > 0 && ` 待定 ${progress.deferred} 条。`}
        {progress.needsNote > 0 && (
          <span className="text-[var(--fail)]"> {progress.needsNote} 条不通过还没写原因。</span>
        )}
      </p>
    </section>
  );
}
