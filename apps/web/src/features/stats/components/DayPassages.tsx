import { useState } from "react";
import { Button, InlineError } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import type { BookWords } from "../hooks/useBookWords";
import type { DayMarks } from "../hooks/useDayMarks";

/** Passages shown before the rest are asked for: a day of study may have fifty. */
const SHOWN = 6;

type Props = {
  dayMarks: DayMarks;
  words: BookWords;
  /** More than one book was read that day, and a passage says which it is from. */
  severalBooks: boolean;
};

/** What was marked on a day: the passages, and what was written about them. */
export function DayPassages({ dayMarks: { marks, failure, retry }, words, severalBooks }: Props) {
  const { t } = useTranslation(["stats", "common"]);
  const [all, setAll] = useState(false);
  if (failure) {
    const { body, retryable } = describeError(failure.error, { fallback: t("day.marksFailed") });
    return (
      <InlineError
        className="mt-8"
        onRetry={retryable ? retry : undefined}
        retryLabel={t("common:errorBoundary.retry")}
      >
        {body}
      </InlineError>
    );
  }
  if (marks.length === 0) return null;
  const shown = all ? marks : marks.slice(0, SHOWN);
  return (
    <div className="ra-motion-fade-in mt-8">
      <h4 className="text-label text-fg-muted">{t("day.marks")}</h4>
      <ul className="mt-2 space-y-4">
        {shown.map((mark) => (
          <li key={mark.id}>
            {mark.text && <p className="line-clamp-6 font-serif text-base leading-7 text-fg">{mark.text}</p>}
            {mark.type === "note" && mark.content && (
              <p className="mt-1 line-clamp-6 text-sm leading-6 text-fg-muted">{mark.content}</p>
            )}
            {severalBooks && <p className="mt-1 text-caption text-fg-muted">{words.name(mark.bookId)}</p>}
          </li>
        ))}
      </ul>
      {shown.length < marks.length && (
        <Button variant="link" size="sm" className="mt-3 font-normal text-fg-muted" onClick={() => setAll(true)}>
          {t("day.more", { count: marks.length - shown.length })}
        </Button>
      )}
    </div>
  );
}
