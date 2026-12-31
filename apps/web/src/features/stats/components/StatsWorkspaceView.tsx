import { useMemo, useRef, useState, type ReactNode } from "react";
import { useAtom, useAtomValue } from "jotai";
import { ChartLineUp } from "@phosphor-icons/react";
import { Button, EmptyState, InlineError } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { readingStatsAtom } from "@/state/ui";
import type { LibraryBook } from "@/features/library";
import { useBookWords } from "../hooks/useBookWords";
import type { ReadingTimeLoad } from "../hooks/useReadingTimeLoad";
import { useScrollPlace } from "../hooks/useScrollPlace";
import type { StatsMarks } from "../hooks/useStatsMarks";
import { besidePeriod, daysIn, isYear, readingRecord, yearOfDay, type ReadingRecord } from "../lib/reading-record";
import { spokenPeriod } from "../lib/words";
import { monthChartShownAtom } from "../state/month-chart";
import { statsPlaceAtom } from "../state/stats-place";
import { MonthDiary } from "./MonthDiary";
import { PeriodHeader } from "./PeriodHeader";
import { PeriodNav } from "./PeriodNav";
import { YearInCovers } from "./YearInCovers";

export type StatsWorkspaceViewProps = {
  books: LibraryBook[];
  /** What was marked in the month shown; the container reads it. */
  marks: StatsMarks;
  /** Whether the reading time could be read; absent where it always is (stories). */
  readingTime?: ReadingTimeLoad;
  /** A phone's header names the page; elsewhere only a screen reader needs to be told. */
  titleInHeader?: boolean;
  /** What plugins have on the page, over the period shown. */
  sections?: ReactNode;
  onOpenBook: (book: LibraryBook) => void;
};

const PAGE = "ra-motion-page-enter mx-auto max-w-5xl px-6";
const MESSAGE = `${PAGE} flex min-h-full flex-col items-center justify-center py-16`;

/**
 * The stats page — the view half: a year as small calendars of the covers read
 * each day, and a month written down as a diary. The reading time comes from
 * `readingStatsAtom`, and what is shown from `statsPlaceAtom`.
 */
export function StatsWorkspaceView({
  books,
  marks,
  readingTime,
  titleInHeader = false,
  sections,
  onOpenBook,
}: StatsWorkspaceViewProps) {
  const { t } = useTranslation(["stats", "common"]);
  const store = useAtomValue(readingStatsAtom);
  // One clock reading per visit: the page mounts each time it is opened.
  const [now] = useState(() => Date.now());
  const { span } = marks;
  const record = useMemo(() => readingRecord(store, books, now, span), [store, books, now, span]);

  if (readingTime?.failure) {
    // What the app holds is not the reading time: neither an empty page nor partial figures.
    const failure = describeError(readingTime.failure.error);
    return (
      <div className={MESSAGE}>
        <InlineError
          className="w-full max-w-md"
          title={t("readingTimeFailed")}
          onRetry={failure.retryable ? readingTime.retry : undefined}
          retryLabel={t("common:errorBoundary.retry")}
        >
          {failure.body}
        </InlineError>
      </div>
    );
  }

  if (!record) {
    // Whether there is a mark to show is not known yet.
    if (span === undefined) return null;
    return (
      <div className={MESSAGE}>
        <EmptyState
          icon={<ChartLineUp size={32} weight="regular" />}
          title={t("empty.title")}
          description={t("empty.description")}
        />
      </div>
    );
  }

  return (
    <RecordPage
      record={record}
      marks={marks}
      titleInHeader={titleInHeader}
      sections={sections}
      onOpenBook={onOpenBook}
    />
  );
}

type RecordPageProps = Pick<StatsWorkspaceViewProps, "marks" | "sections" | "onOpenBook"> & {
  record: ReadingRecord;
  titleInHeader: boolean;
};

function RecordPage({ record, marks, titleInHeader, sections, onOpenBook }: RecordPageProps) {
  const { t } = useTranslation("stats");
  const page = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useAtom(statsPlaceAtom);
  const [chartShown, setChartShown] = useAtom(monthChartShownAtom);
  const words = useBookWords(record);
  const period = place.period ?? yearOfDay(record.last);
  const year = isYear(period);
  useScrollPlace(page, period, year || marks.marks !== null);
  const go = (to: string) => setPlace((from) => ({ ...from, period: to }));
  const [previous, next] = [besidePeriod(record, period, -1), besidePeriod(record, period, 1)];
  return (
    <div
      ref={page}
      className={`${PAGE} pt-6 pb-[max(2.5rem,calc(1rem+var(--ra-safe-bottom)))] sm:pt-8 lg:grid lg:grid-cols-[7rem_minmax(0,1fr)] lg:gap-x-10`}
    >
      {!titleInHeader && <h1 className="sr-only">{t("title")}</h1>}
      <PeriodNav record={record} period={period} onPeriodChange={go} />
      <div className="min-w-0">
        {sections}
        <PeriodHeader
          title={spokenPeriod(period)}
          previousLabel={t(year ? "year.previous" : "month.previous")}
          nextLabel={t(year ? "year.next" : "month.next")}
          onPrevious={previous === null ? undefined : () => go(previous)}
          onNext={next === null ? undefined : () => go(next)}
        >
          {!year && daysIn(record, period).length > 0 && (
            <Button
              variant="link"
              size="sm"
              aria-expanded={chartShown}
              onClick={() => setChartShown(!chartShown)}
              className="shrink-0 font-normal text-fg-muted hover:text-fg hover:no-underline"
            >
              {t(chartShown ? "chart.hide" : "chart.show")}
            </Button>
          )}
        </PeriodHeader>
        {year ? (
          <YearInCovers
            key={period}
            record={record}
            words={words}
            year={period}
            onOpenMonth={go}
            onOpenBook={onOpenBook}
          />
        ) : (
          <MonthDiary
            key={period}
            record={record}
            words={words}
            month={period}
            marks={marks}
            chartShown={chartShown}
            onOpenBook={onOpenBook}
          />
        )}
      </div>
    </div>
  );
}
