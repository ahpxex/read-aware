import { quotePassage } from "../lib/quote-passage";
import { ChatCircleText } from "@phosphor-icons/react";
import { cn } from "@read-aware/ui/cn";
import type { QuestionThread } from "../lib/question-thread";
import { useTranslation } from "@/i18n";
import { formatTimestamp, NotesListRow } from "./AnnotationRow";

/**
 * The questions asked about one place in a book, as a notes list shows them:
 * the passage (when they were about one), the first question and the start of
 * its answer, and how many questions followed. Opening it goes to the passage,
 * or for a chapter's questions to the book's conversation; deleting it deletes
 * them from the conversation.
 */
export function QuestionThreadRow({
  thread,
  onOpen,
  onDelete,
}: {
  thread: QuestionThread;
  onOpen: (thread: QuestionThread) => void;
  onDelete: (thread: QuestionThread) => void;
}) {
  const { t } = useTranslation("ai");
  return (
    <NotesListRow
      onOpen={() => onOpen(thread)}
      deleteLabel={t("note.deleteThread", { count: thread.count })}
      onDelete={() => onDelete(thread)}
    >
      {thread.text && <p className="line-clamp-2 text-[13px] leading-relaxed text-fg">{quotePassage(thread.text)}</p>}
      {thread.question && (
        <p className={cn("flex gap-1.5 text-[13px] leading-relaxed text-fg", thread.text && "mt-1")}>
          <ChatCircleText size={14} aria-hidden="true" className="mt-[3px] shrink-0 text-fg-subtle" />
          <span className="line-clamp-2">{thread.question}</span>
        </p>
      )}
      {thread.answer && <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-fg-muted">{thread.answer}</p>}
      <p className="mt-1 text-[11px] text-fg-subtle">
        {formatTimestamp(thread.updatedAt)}
        {thread.count > 1 && ` · ${t("note.threadCount", { count: thread.count })}`}
      </p>
    </NotesListRow>
  );
}
