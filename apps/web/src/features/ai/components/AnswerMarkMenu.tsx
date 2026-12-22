import { Eraser, Highlighter } from "@phosphor-icons/react";
import { IconButton, Tooltip } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { ANSWER_MARK_MENU_ATTR, type AnswerMarkTarget } from "../hooks/useAnswerMarkSelection";

/** Room the menu needs above its words before it goes below them instead. */
const ROOM_ABOVE = 44;

/**
 * The one action on words of a reply: mark them, or remove the mark pressed.
 * A small bar over the words, in the reader's mark menu's vocabulary; it sits
 * in the transcript's content and scrolls with it. No shared control anchors
 * to a text selection (a Popover opens from a trigger of its own), hence the
 * positioned bar.
 */
export function AnswerMarkMenu({
  target,
  onMark,
  onUnmark,
}: {
  target: AnswerMarkTarget | null;
  onMark: () => void;
  onUnmark: () => void;
}) {
  const { t } = useTranslation("ai");
  if (!target) return null;
  const { rect } = target;
  const below = rect.top < ROOM_ABOVE;
  const label = target.kind === "selection" ? t("chat.markAnswer") : t("chat.unmarkAnswer");
  return (
    <div
      {...{ [ANSWER_MARK_MENU_ATTR]: "" }}
      // Pressing the bar keeps the selection it acts on.
      onPointerDown={(event) => event.preventDefault()}
      className={cn(
        "ra-motion-overlay-pop absolute z-10 flex -translate-x-1/2 items-center rounded-surface border border-border bg-[var(--ra-main-surface-color)] p-1 shadow-[0_4px_16px_-6px_rgba(28,25,23,0.25)]",
        below ? "mt-2" : "-mt-2 -translate-y-full",
      )}
      style={{
        left: `clamp(2rem, ${rect.left + rect.width / 2}px, calc(100% - 2rem))`,
        top: below ? rect.top + rect.height : rect.top,
      }}
    >
      <Tooltip content={label} side={below ? "bottom" : "top"}>
        <IconButton
          label={label}
          size="sm"
          onClick={target.kind === "selection" ? onMark : onUnmark}
          className="rounded-control text-fg-muted hover:bg-fg/5 hover:text-fg focus-visible:ring-fg"
          icon={
            target.kind === "selection" ? (
              <Highlighter size={14} weight="regular" aria-hidden="true" />
            ) : (
              <Eraser size={14} weight="regular" aria-hidden="true" />
            )
          }
        />
      </Tooltip>
    </div>
  );
}
