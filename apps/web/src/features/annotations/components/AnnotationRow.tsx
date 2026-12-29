import { quotePassage } from "../lib/quote-passage";
import { useRef, type ReactNode } from "react";
import { NotePencil, Trash } from "@phosphor-icons/react";
import { IconButton } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { formatDate, useTranslation } from "@/i18n";
import { UNDERLINE_STROKE } from "../lib/mark-colors";
import { useSwipeReveal } from "../hooks/useSwipeReveal";
import type { Highlight, Note } from "../lib/annotation-types";

/** How far a row slides open on touch, uncovering its delete action. */
const DELETE_REVEAL_PX = 80;

export function formatTimestamp(iso: string): string {
  return formatDate(new Date(iso), { month: "short", day: "numeric" });
}

/**
 * A row of a notes list: a rule beside what it says, which opens it, and a
 * delete action. Deleting is a hover trash control for a mouse, at the end of
 * the date line. On touch the row swipes left to uncover a Delete action
 * instead of showing a trash can on every row; the control stays in the
 * accessibility tree there, for a screen reader that cannot swipe.
 */
export function NotesListRow({
  rule,
  onOpen,
  deleteLabel,
  onDelete,
  children,
}: {
  /** The rule's color; the neutral rule without one. */
  rule?: string;
  onOpen: () => void;
  deleteLabel: string;
  onDelete: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation("ai");
  const rowRef = useRef<HTMLDivElement | null>(null);
  const reveal = useSwipeReveal(rowRef, DELETE_REVEAL_PX);

  return (
    <div ref={rowRef} className="relative overflow-hidden rounded-control">
      {reveal.offset < 0 && (
        // oxlint-disable-next-line react/forbid-elements -- swipe-revealed delete surface sized by the drag offset
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          onClick={onDelete}
          style={{ width: -reveal.offset }}
          className="absolute inset-y-0 right-0 flex items-center justify-center overflow-hidden bg-danger-fill font-sans text-[13px] font-medium text-white"
        >
          <span className="px-2">{t("annotation.delete")}</span>
        </button>
      )}
      <div
        style={{ transform: reveal.offset ? `translateX(${reveal.offset}px)` : undefined }}
        className={cn(
          "group relative rounded-control transition-colors hover:bg-fg/5",
          !reveal.dragging && "transition-[transform,background-color] duration-200 ease-out",
        )}
      >
        {/* oxlint-disable-next-line react/forbid-elements -- notes list row that opens what it lists */}
        <button
          type="button"
          onClick={() => {
            // A tap on an open row closes it rather than leaving the list.
            if (reveal.offset) reveal.close();
            else onOpen();
          }}
          className="flex w-full min-w-0 gap-3 rounded-control px-2 py-2 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
        >
          <span
            aria-hidden="true"
            className={cn("w-[3px] shrink-0 self-stretch rounded-full", !rule && "bg-border-strong")}
            style={rule ? { backgroundColor: rule } : undefined}
          />
          <div className="min-w-0 flex-1 font-sans">{children}</div>
        </button>
        <IconButton
          label={deleteLabel}
          size="sm"
          onClick={onDelete}
          // On the date line's right end: the short date never reaches it, so
          // the passage keeps the row's full width instead of a reserved gutter.
          className="absolute right-1 bottom-0.5 text-fg-subtle opacity-0 hover:text-danger focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:sr-only"
          icon={<Trash size={12} weight="regular" />}
        />
      </div>
    </div>
  );
}

/**
 * One annotation in a list: a rule in its highlight color beside the quoted
 * passage, any note beneath it, and the date. Tapping it navigates to the
 * passage.
 *
 * Set in the app's own type, not the reading typography: a list of excerpts
 * is for scanning back through, and at a book's face and size it reads as a
 * stack of paragraphs instead.
 */
export function AnnotationRow({
  annotation,
  onNavigate,
  onDelete,
}: {
  annotation: Highlight | Note;
  onNavigate: (cfiRange: string) => void;
  onDelete: (id: string) => void;
}) {
  const { t } = useTranslation("ai");
  const rule = annotation.type === "highlight" ? UNDERLINE_STROKE[annotation.color] : undefined;

  return (
    <NotesListRow
      rule={rule}
      onOpen={() => {
        if (annotation.cfiRange) onNavigate(annotation.cfiRange);
      }}
      deleteLabel={t("annotation.delete")}
      onDelete={() => onDelete(annotation.id)}
    >
      <p className="line-clamp-3 text-[13px] leading-relaxed text-fg">{quotePassage(annotation.text)}</p>
      {annotation.type === "note" && (
        <p className="mt-1 flex gap-1.5 text-[13px] leading-relaxed text-fg-muted">
          <NotePencil size={14} aria-hidden="true" className="mt-[3px] shrink-0 text-fg-subtle" />
          <span className="line-clamp-3">{annotation.content}</span>
        </p>
      )}
      <p className="mt-1 text-[11px] text-fg-subtle">{formatTimestamp(annotation.createdAt)}</p>
    </NotesListRow>
  );
}
