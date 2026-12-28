import { ChatCircleText } from "@phosphor-icons/react";
import { useTranslation } from "@/i18n";
import { UNDERLINE_STROKE } from "../lib/mark-colors";
import type { AnswerMarkEntry } from "../lib/question-thread";
import { formatTimestamp, NotesListRow } from "./AnnotationRow";

/**
 * Words of an answer the reader marked, in a notes list: the words beside a
 * rule in the mark's color, as a highlight of the book has, over the question
 * they answer. Opening it goes to them in their thread; deleting it takes the
 * mark off the answer.
 */
export function AnswerMarkRow({
  mark,
  onOpen,
  onDelete,
}: {
  mark: AnswerMarkEntry;
  onOpen: (mark: AnswerMarkEntry) => void;
  onDelete: (mark: AnswerMarkEntry) => void;
}) {
  const { t } = useTranslation("ai");
  const { question } = mark;
  return (
    <NotesListRow
      rule={UNDERLINE_STROKE[mark.color]}
      onOpen={() => onOpen(mark)}
      deleteLabel={t("annotation.delete")}
      onDelete={() => onDelete(mark)}
    >
      <p className="line-clamp-3 text-[13px] leading-relaxed text-fg">{mark.text}</p>
      {question && (
        <p className="mt-1 flex gap-1.5 text-[13px] leading-relaxed text-fg-muted">
          <ChatCircleText size={14} aria-hidden="true" className="mt-[3px] shrink-0 text-fg-subtle" />
          <span className="line-clamp-1">{question}</span>
        </p>
      )}
      <p className="mt-1 text-[11px] text-fg-subtle">{formatTimestamp(mark.createdAt)}</p>
    </NotesListRow>
  );
}
