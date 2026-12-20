import { Caption, Spinner } from "@read-aware/ui";

/**
 * What the model is doing right now: a small spinner and a quiet label. The
 * transcript's waiting row and the activity header share it, so the one hands
 * over to the other without the label moving.
 */
export function ChatActivityStatus({ label }: { label: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1">
      <Spinner size="sm" className="mx-0.5 h-3 w-3 shrink-0" />
      <Caption className="min-w-0 truncate text-fg-subtle">{label}</Caption>
    </span>
  );
}
