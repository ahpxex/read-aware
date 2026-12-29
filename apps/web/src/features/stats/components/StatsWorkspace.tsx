/**
 * The stats page — the container half. It reads whether the reading time could
 * be read (`useReadingTimeLoad`) and what was marked on the day that is opened
 * (`useDayMarks`); the page itself is `StatsWorkspaceView`.
 */
import { useAtomValue } from "jotai";
import type { LibraryBook } from "@/features/library";
import { PageTitle, usePageTitleInHeader } from "@/features/navigation";
import { useDayMarks } from "../hooks/useDayMarks";
import { useReadingTimeLoad } from "../hooks/useReadingTimeLoad";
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
  const dayMarks = useDayMarks(useAtomValue(statsPlaceAtom).day);
  const titleInHeader = usePageTitleInHeader();
  return (
    <>
      <PageTitle page="stats" />
      <StatsWorkspaceView
        books={books}
        dayMarks={dayMarks}
        readingTime={readingTime}
        titleInHeader={titleInHeader}
        onOpenBook={onOpenBook}
      />
    </>
  );
}
