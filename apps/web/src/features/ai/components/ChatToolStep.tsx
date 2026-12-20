import { useId, useState } from "react";
import { CaretRight, Check, WarningCircle } from "@phosphor-icons/react";
import { Button, Caption, Collapse, Spinner } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useDelayedFlag } from "../../../hooks/useDelayedFlag";
import { useHeldValue } from "../../../hooks/useHeldValue";
import { useTranslation } from "../../../i18n";
import { useChatToolLabel } from "../hooks/useChatToolLabel";
import type { ChatToolPart } from "../lib/chat-types";

/**
 * How long a call runs before its live trace opens. Most calls finish well
 * inside this; opening their arguments only to close them a moment later
 * flashed a block of raw JSON at the reader.
 */
const TRACE_REVEAL_MS = 1200;
/** The least time a call shows as running, so a fast one still reads as a step. */
const RUNNING_HOLD_MS = 400;

/**
 * One tool call in the assistant's turn, rendered as a quiet activity row: the
 * same chevron glyph as the thinking disclosure (a spinner while running), a
 * localized label, and the distilled argument (e.g. the search query). Errors
 * stay understated — a plain suffix, no red banner.
 */
export function ChatToolStep({ part, liveTrace = false }: { part: ChatToolPart; liveTrace?: boolean }) {
  const { t } = useTranslation("ai");
  const contentId = useId();
  const label = useChatToolLabel(part.tool);
  const running = useHeldValue(part.state === "running", RUNNING_HOLD_MS);
  const hasTrace = Boolean(part.input || part.output);
  // A slow live call opens its arguments and partial output while it runs and
  // folds again once it settles; a reader's own toggle wins.
  const revealed = useDelayedFlag(liveTrace && part.state === "running" && hasTrace, TRACE_REVEAL_MS);
  const [override, setOverride] = useState<boolean | undefined>(undefined);
  const expanded = hasTrace && (override ?? revealed);

  const row = (
    <>
      {running ? (
        <Spinner size="sm" className="mx-0.5 h-3 w-3 shrink-0" />
      ) : hasTrace ? (
        <CaretRight
          size={12}
          className={cn("shrink-0 text-fg-subtle transition-transform", expanded && "rotate-90")}
          aria-hidden="true"
        />
      ) : part.state === "error" ? (
        <WarningCircle size={12} className="shrink-0 text-fg-subtle" aria-hidden="true" />
      ) : (
        <Check size={12} className="shrink-0 text-fg-subtle" aria-hidden="true" />
      )}
      <Caption className={cn("truncate", running ? "text-fg-muted" : "text-fg-subtle")}>
        {label}
        {part.detail ? ` · ${part.detail}` : null}
        {part.state === "error" ? ` — ${t("chat.tools.failed")}` : null}
      </Caption>
    </>
  );

  return (
    <div className="min-w-0" data-chat-tool-step={part.id}>
      {hasTrace ? (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={() => setOverride(!expanded)}
          className="h-auto w-full justify-start gap-1 p-0 text-left font-normal hover:bg-transparent active:bg-transparent"
        >
          {row}
        </Button>
      ) : (
        <div className="flex min-w-0 items-center gap-1">{row}</div>
      )}
      {hasTrace && (
        <Collapse id={contentId} open={expanded} lazy>
          <div className="ml-1.5 mt-1.5 space-y-2 border-l border-border pl-3">
            {part.input && <TraceValue label={t("chat.tools.input")} value={part.input} />}
            {part.output && <TraceValue label={t("chat.tools.output")} value={part.output} />}
            {running && <Caption className="ra-chat-pulse block text-fg-subtle">{t("chat.tools.running")}</Caption>}
          </div>
        </Collapse>
      )}
    </div>
  );
}

function TraceValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <Caption className="mb-1 block text-fg-subtle">{label}</Caption>
      <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-fg-muted">
        {value}
      </pre>
    </div>
  );
}
