import { useId, useLayoutEffect, useRef, useState } from "react";
import { CaretRight } from "@phosphor-icons/react";
import { Button, Caption, Collapse } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "../../../i18n";

/** The full text of the turn's reasoning. */
export function ChatThoughtText({ text }: { text: string }) {
  return <p className="whitespace-pre-wrap text-caption leading-relaxed text-fg-muted">{text}</p>;
}

/**
 * The live tail of the reasoning while it streams: bottom-anchored, the top
 * fading out once it overflows. Watching the work happen beats staring at a
 * spinner; the activity header above it already says "Thinking…".
 */
export function ChatThinkingTail({ text }: { text: string }) {
  const tailRef = useRef<HTMLDivElement | null>(null);
  const [clipped, setClipped] = useState(false);

  // The fade mask only makes sense once the tail actually overflows —
  // fading the first line of a short thought reads as a rendering bug.
  // Measured before paint, so the mask never lags a frame behind the text.
  useLayoutEffect(() => {
    const el = tailRef.current;
    if (el) setClipped(el.scrollHeight > el.clientHeight + 1);
  }, [text]);

  if (!text.trim()) return null;
  return (
    <div
      ref={tailRef}
      className={cn(
        "flex max-h-24 flex-col justify-end overflow-hidden",
        clipped && "[mask-image:linear-gradient(to_bottom,transparent,black_2.5rem)]",
      )}
    >
      <p className="whitespace-pre-wrap text-caption leading-relaxed text-fg-subtle">{text}</p>
    </div>
  );
}

/**
 * The settled reasoning of a turn that also used tools, behind the quiet
 * "Thought process" disclosure: available, never imposed.
 */
export function ChatThinking({ text }: { text: string }) {
  const { t } = useTranslation("ai");
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();

  return (
    <div className="min-w-0">
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => setExpanded((open) => !open)}
        className="h-auto w-fit justify-start gap-1 p-0 text-left font-normal text-fg-subtle hover:bg-transparent hover:text-fg-muted active:bg-transparent"
      >
        <CaretRight
          size={12}
          className={cn("shrink-0 text-fg-subtle transition-transform", expanded && "rotate-90")}
          aria-hidden="true"
        />
        <Caption className="text-fg-subtle">{t("chat.thought")}</Caption>
      </Button>
      <Collapse id={contentId} open={expanded} lazy>
        <div className="mt-1.5 border-l border-border pl-4">
          <ChatThoughtText text={text} />
        </div>
      </Collapse>
    </div>
  );
}
