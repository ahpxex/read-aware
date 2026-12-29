import { useMemo, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { ChartLineUp } from "@phosphor-icons/react";
import { EmptyState, InlineError, Tabs } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { readingStatsAtom } from "@/state/ui";
import type { LibraryBook } from "@/features/library";
import type { DayMarks } from "../hooks/useDayMarks";
import type { ReadingTimeLoad } from "../hooks/useReadingTimeLoad";
import { monthOfDay, readingRecord, yearOfDay } from "../lib/reading-record";
import { statsPlaceAtom, type StatsPlace } from "../state/stats-place";
import { MonthOfCovers } from "./MonthOfCovers";
import { YearOfPiles } from "./YearOfPiles";

export type StatsWorkspaceViewProps = {
  books: LibraryBook[];
  /** What was marked on the day that is opened; the container reads it. */
  dayMarks: DayMarks;
  /** Whether the reading time could be read; absent where it always is (stories). */
  readingTime?: ReadingTimeLoad;
  /** A phone's header names the page; elsewhere only a screen reader needs to be told. */
  titleInHeader?: boolean;
  onOpenBook: (book: LibraryBook) => void;
};

const VIEWS = ["month", "year"] as const;
const PAGE = "ra-motion-page-enter mx-auto max-w-5xl px-6";
const MESSAGE = `${PAGE} flex min-h-full flex-col items-center justify-center py-16`;

/**
 * The stats page — the view half: a month as the covers read each day, and a
 * year as the piles its books make. The reading time comes from
 * `readingStatsAtom`, and what is shown from `statsPlaceAtom`.
 */
export function StatsWorkspaceView({
  books,
  dayMarks,
  readingTime,
  titleInHeader = false,
  onOpenBook,
}: StatsWorkspaceViewProps) {
  const { t } = useTranslation(["stats", "common"]);
  const store = useAtomValue(readingStatsAtom);
  const [place, setPlace] = useAtom(statsPlaceAtom);
  // One clock reading per visit: the page mounts each time it is opened.
  const [now] = useState(() => Date.now());
  const record = useMemo(() => readingRecord(store, books, now), [store, books, now]);
  const go = (to: Partial<StatsPlace>) => setPlace((from) => ({ ...from, ...to }));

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

  const openMonth = (month: string) => go({ view: "month", month, day: null });
  const panels = {
    month: (
      <MonthOfCovers
        record={record}
        month={place.month ?? monthOfDay(record.last)}
        day={place.day}
        dayMarks={dayMarks}
        onMonthChange={openMonth}
        onDayChange={(day) => go({ day })}
        onOpenBook={onOpenBook}
      />
    ),
    year: (
      <YearOfPiles
        record={record}
        year={place.year ?? yearOfDay(record.last)}
        book={place.book}
        onYearChange={(year) => go({ year, book: null })}
        onBookChange={(book) => go({ book })}
        onOpenMonth={openMonth}
        onOpenBook={onOpenBook}
      />
    ),
  };
  return (
    <div className={`${PAGE} pt-6 pb-[max(2.5rem,calc(1rem+var(--ra-safe-bottom)))] sm:pt-8`}>
      {!titleInHeader && <h1 className="sr-only">{t("title")}</h1>}
      <Tabs
        ariaLabel={t("views")}
        variant="nav"
        tabListClassName="border-transparent"
        activeIndex={VIEWS.indexOf(place.view)}
        onActiveIndexChange={(index) => go({ view: VIEWS[index]! })}
        items={VIEWS.map((view) => ({ label: t(`view.${view}`), content: panels[view] }))}
      />
    </div>
  );
}
