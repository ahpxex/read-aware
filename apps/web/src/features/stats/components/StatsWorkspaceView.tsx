import { useMemo, useState } from "react";
import { useAtomValue } from "jotai";
import { ChartLineUp } from "@phosphor-icons/react";
import { Body, EmptyState, Heading, Tabs, InlineError } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { readingStatsAtom } from "@/state/ui";
import type { LibraryBook } from "@/features/library";
import { formatReadingDuration } from "@/features/reader";
import { computeGlobalInsights, periodTabLabel, STATS_PERIODS } from "../lib/reading-insights";
import type { AnnotationCounts } from "../hooks/useAnnotationCounts";
import type { ReadingTimeLoad } from "../hooks/useReadingTimeLoad";
import { PeriodOverview } from "./PeriodOverview";

export type StatsWorkspaceViewProps = {
  books: LibraryBook[];
  /** Library-wide note/highlight counts; the container loads them. */
  annotations: AnnotationCounts;
  /** Whether the reading time could be read; absent where it always is (stories). */
  readingTime?: ReadingTimeLoad;
  onOpenBook: (book: LibraryBook) => void;
};

/**
 * The stats page — the view half. The reading store comes from
 * `readingStatsAtom`; the annotation counts come in as a prop because they
 * load from the annotations store (see `StatsWorkspace`, the container).
 */
export function StatsWorkspaceView({ books, annotations, readingTime, onOpenBook }: StatsWorkspaceViewProps) {
  const { t } = useTranslation(["stats", "common"]);
  const store = useAtomValue(readingStatsAtom);
  // One clock reading per visit (the page mounts each time it is opened). A
  // fresh Date.now() every render made `now` a new dependency each time, so
  // the insights and every period's charts were rebuilt on any re-render —
  // the annotation counts arriving, for one.
  const [now] = useState(() => Date.now());

  const insights = useMemo(() => computeGlobalInsights(store, now), [store, now]);
  const countsFailure = annotations.loadFailed
    ? describeError(annotations.loadError, { fallback: t("annotationCountsFailed") })
    : null;

  const tabs = useMemo(
    () =>
      STATS_PERIODS.map((period) => ({
        label: periodTabLabel(t, period),
        content: (
          <div className="pt-8">
            <PeriodOverview
              period={period}
              store={store}
              books={books}
              annotations={annotations}
              now={now}
              onOpenBook={onOpenBook}
            />
          </div>
        ),
      })),
    // `t` is rebound per language, so the labels rebuild on a switch.
    [store, books, annotations, now, onOpenBook, t],
  );

  if (readingTime?.failure) {
    // What the app holds is not the reading time: neither an empty page nor partial figures.
    const failure = describeError(readingTime.failure.error);
    return (
      <div className="ra-motion-page-enter mx-auto flex min-h-full max-w-5xl flex-col items-center justify-center px-6 py-16">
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

  if (insights.totalMs === 0) {
    return (
      <div className="ra-motion-page-enter mx-auto flex min-h-full max-w-5xl flex-col items-center justify-center px-6 py-16">
        <EmptyState
          icon={<ChartLineUp size={32} weight="regular" />}
          title={t("empty.title")}
          description={t("empty.description")}
        />
      </div>
    );
  }

  return (
    <div className="ra-motion-page-enter mx-auto max-w-5xl px-6 pt-8 pb-[max(2rem,calc(1rem+var(--ra-safe-bottom)))] sm:pt-10 sm:pb-[max(2.5rem,calc(1rem+var(--ra-safe-bottom)))]">
      <div className="mb-6">
        <Heading size="2xl">{t("title")}</Heading>
        <Body size="sm" className="mt-1 text-fg-muted">
          {t("summary.books", {
            duration: formatReadingDuration(insights.totalMs),
            count: insights.booksWithReading,
          })}
          {insights.currentStreak > 0 ? ` · ${t("summary.streak", { count: insights.currentStreak })}` : ""}
        </Body>
      </div>

      {countsFailure && (
        <div className="mb-4">
          <InlineError
            onRetry={countsFailure.retryable ? () => void annotations.refresh() : undefined}
            retryLabel={t("common:errorBoundary.retry")}
          >
            {countsFailure.body}
          </InlineError>
        </div>
      )}
      <Tabs items={tabs} variant="underline" ariaLabel={t("periodTablist")} />
    </div>
  );
}
