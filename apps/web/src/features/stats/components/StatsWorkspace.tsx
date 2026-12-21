/**
 * The stats page — the container half. It owns the annotation-count load
 * (`useAnnotationCounts`) and whether the reading time could be read
 * (`useReadingTimeLoad`); the page itself is `StatsWorkspaceView`.
 */
import type { LibraryBook } from "@/features/library";
import { useAnnotationCounts } from "../hooks/useAnnotationCounts";
import { useReadingTimeLoad } from "../hooks/useReadingTimeLoad";
import { StatsWorkspaceView } from "./StatsWorkspaceView";

export function StatsWorkspace({
  books,
  onOpenBook,
}: {
  books: LibraryBook[];
  onOpenBook: (book: LibraryBook) => void;
}) {
  const annotations = useAnnotationCounts();
  const readingTime = useReadingTimeLoad();
  return (
    <StatsWorkspaceView books={books} annotations={annotations} readingTime={readingTime} onOpenBook={onOpenBook} />
  );
}
