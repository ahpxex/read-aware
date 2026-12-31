/**
 * The stats page — the container half. It reads whether the reading time could
 * be read (`useReadingTimeLoad`) and what was marked in the month shown
 * (`useStatsMarks`); the page itself is `StatsWorkspaceView`.
 */
import { useAtomValue } from "jotai";
import type { LibraryBook } from "@/features/library";
import { PageTitle, usePageTitleInHeader } from "@/features/navigation";
import { PluginSections } from "@/features/plugins";
import { useReadingTimeLoad } from "../hooks/useReadingTimeLoad";
import { useStatsMarks } from "../hooks/useStatsMarks";
import { isYear } from "../lib/reading-record";
import { statsPlaceAtom } from "../state/stats-place";
import { StatsWorkspaceView } from "./StatsWorkspaceView";

export function StatsWorkspace({
  books,
  onOpenBook,
}: {
  books: LibraryBook[];
  onOpenBook: (book: LibraryBook) => void;
}) {
  const readingTime = useReadingTimeLoad();
  const { period } = useAtomValue(statsPlaceAtom);
  const marks = useStatsMarks(period && !isYear(period) ? period : null);
  const titleInHeader = usePageTitleInHeader();
  return (
    <>
      <PageTitle page="stats" />
      <StatsWorkspaceView
        books={books}
        marks={marks}
        readingTime={readingTime}
        titleInHeader={titleInHeader}
        sections={<PluginSections place="stats" className="pb-9" />}
        onOpenBook={onOpenBook}
      />
    </>
  );
}
