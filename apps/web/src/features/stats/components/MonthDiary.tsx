import { useMemo, useRef } from "react";
import { InlineError } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { describeError, useTranslation } from "@/i18n";
import type { LibraryBook } from "@/features/library";
import { preferredScrollBehavior } from "@/features/settings";
import type { BookWords } from "../hooks/useBookWords";
import type { StatsMarks } from "../hooks/useStatsMarks";
import { diaryOf, entryOf } from "../lib/diary";
import { daysIn, type ReadingRecord } from "../lib/reading-record";
import { DiaryDay } from "./DiaryDay";
import { MonthChart } from "./MonthChart";
import { RemovedTime, saysRemoved } from "./RemovedTime";

/** Days without reading that are worth a word between two entries. */
const IDLE = 3;

type Props = {
  record: ReadingRecord;
  words: BookWords;
  month: string;
  marks: StatsMarks;
  chartShown: boolean;
  onOpenBook: (book: LibraryBook) => void;
};

/** A month written down day by day, the latest first, and above it on request a chart of it. */
export function MonthDiary({ record, words, month, marks: { marks, failure, retry }, chartShown, onOpenBook }: Props) {
  const { t } = useTranslation(["stats", "common"]);
  const list = useRef<HTMLOListElement>(null);
  const entries = useMemo(() => diaryOf(record, month, marks ?? []), [record, month, marks]);
  const goToDay = (day: string) => {
    const entry = list.current?.querySelector<HTMLElement>(`[data-from="${entryOf(entries, day)?.from}"]`);
    // Who came by keyboard goes on from there.
    entry?.focus({ preventScroll: true });
    entry?.scrollIntoView({ block: "center", behavior: preferredScrollBehavior() });
  };
  // Days marked and days read are told together: the diary waits the moment the marks take to be read.
  if (!marks) return null;
  const failed = failure && describeError(failure.error, { fallback: t("diary.marksFailed") });
  return (
    <>
      {chartShown && daysIn(record, month).length > 0 && (
        <div className="mt-8 mb-12">
          <MonthChart record={record} words={words} month={month} onPickDay={goToDay} onOpenBook={onOpenBook} />
        </div>
      )}
      {failed && (
        <InlineError
          className="mt-8 max-w-[34rem]"
          title={t("diary.marksFailed")}
          onRetry={failed.retryable ? retry : undefined}
          retryLabel={t("common:errorBoundary.retry")}
        >
          {failed.body}
        </InlineError>
      )}
      {entries.length > 0 && (
        <ol ref={list} className="mt-8">
          {entries.map((entry, index) => {
            const { from, idle } = entry;
            const gap = index > 0 && idle >= IDLE;
            return (
              <li
                key={from}
                data-from={from}
                tabIndex={-1}
                className={cn("focus:outline-none", index > 0 && !gap && "mt-7")}
              >
                {gap && (
                  <p className="py-5 pl-16 font-serif text-label text-fg-subtle tabular-nums sm:pl-24">
                    {t("diary.idle", { count: idle })}
                  </p>
                )}
                <DiaryDay entry={entry} record={record} words={words} onOpenBook={onOpenBook} />
              </li>
            );
          })}
        </ol>
      )}
      {entries.length === 0 && !failed && !saysRemoved(record, month) && (
        <p className="mt-10 font-serif text-lg text-fg-muted">{t("month.none")}</p>
      )}
      <RemovedTime record={record} period={month} />
    </>
  );
}
