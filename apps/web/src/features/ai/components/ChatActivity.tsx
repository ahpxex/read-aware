import { CaretRight, WarningCircle } from "@phosphor-icons/react";
import { Button, Caption, Collapse } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useChatActivity } from "../hooks/useChatActivity";
import type { ChatActivityPart } from "../lib/chat-activity";
import { ChatActivityStatus } from "./ChatActivityStatus";
import { ChatThinking, ChatThinkingTail, ChatThoughtText } from "./ChatThinking";
import { ChatToolStep } from "./ChatToolStep";

/**
 * The work behind a reply — its reasoning and tool calls — in one compact
 * disclosure that keeps its place from the turn's first thought to its last
 * call. The reasoning sits first, the calls follow in order, and while the
 * model thinks its live tail streams at the bottom, where the work is
 * happening. Opening and folding glide rather than snap.
 */
export function ChatActivity({
  part,
  streaming,
  thinking,
  pendingStatus,
}: {
  part: ChatActivityPart;
  streaming: boolean;
  thinking: boolean;
  pendingStatus?: string;
}) {
  const { contentId, expanded, live, busy, failed, summary, toggle } = useChatActivity(
    part,
    streaming,
    thinking,
    pendingStatus,
  );
  const hasTools = part.tools.length > 0;
  return (
    <div className="min-w-0" data-chat-activity>
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={toggle}
        className="h-auto max-w-full justify-start gap-1 whitespace-normal p-0 text-left font-normal text-fg-subtle hover:bg-transparent hover:text-fg-muted active:bg-transparent"
      >
        <CaretRight
          size={12}
          className={cn("shrink-0 transition-transform", expanded && "rotate-90")}
          aria-hidden="true"
        />
        {busy ? (
          <ChatActivityStatus label={summary} />
        ) : (
          <>
            {failed > 0 && <WarningCircle size={12} className="shrink-0" aria-hidden="true" />}
            <Caption className="min-w-0 truncate text-fg-subtle">{summary}</Caption>
          </>
        )}
      </Button>
      <Collapse id={contentId} open={expanded} lazy>
        <div className="ml-1.5 mt-2 space-y-2 border-l border-border pl-3">
          {!hasTools ? (
            thinking ? (
              <ChatThinkingTail text={part.thought} />
            ) : (
              <ChatThoughtText text={part.thought} />
            )
          ) : (
            <>
              {part.thought && <ChatThinking text={part.thought} />}
              {part.tools.map((step) => (
                <ChatToolStep key={step.id} part={step} liveTrace={live} />
              ))}
              {thinking && <ChatThinkingTail text={part.thought} />}
            </>
          )}
        </div>
      </Collapse>
    </div>
  );
}
