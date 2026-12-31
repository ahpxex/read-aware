import { useRef, type ComponentProps, type ReactNode } from "react";
import { ScrollArea } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useContentsLabels } from "../hooks/useContentsLabels";
import { useReaderFocusTarget } from "../hooks/useReaderFocusTarget";
import type { TocEntry } from "../lib/reader-types";
import { ReaderNotesList } from "./ReaderNotesList";
import { ReaderTocList } from "./ReaderTocList";

const SCROLL_BODY = "pb-[calc(1rem+var(--ra-safe-bottom))]";

/** What the reader's left panel shows; each has its own header button. */
export type ReaderSideView = "contents" | "notes";

/**
 * The reader's left panel: the table of contents, or the book's notes
 * (bookmarks, highlights and notes in one list), chosen from the header. A
 * thread of the notes opens over their list, which keeps its place under it.
 */
export function ReaderContentsPanel({
  book,
  shown,
  view,
  notes,
  thread,
  entries,
  activeIndex,
  onChapterSelect,
}: {
  book: { id: string; title: string; author?: string };
  /** The panel is on screen (the current chapter is revealed only then). */
  shown: boolean;
  view: ReaderSideView;
  notes: ComponentProps<typeof ReaderNotesList>;
  /** The thread open from the notes. */
  thread?: ReactNode;
  entries: TocEntry[];
  activeIndex: number;
  onChapterSelect: (href: string) => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  useReaderFocusTarget(book.id, "toc", listRef);
  const labels = useContentsLabels(book, entries, shown && view === "contents");
  if (view === "notes")
    return (
      <div className="relative h-full min-h-0">
        <ScrollArea inert={Boolean(thread)} className={cn("h-full", thread && "invisible")}>
          <div className={SCROLL_BODY}>
            <ReaderNotesList {...notes} />
          </div>
        </ScrollArea>
        {thread && <div className="absolute inset-0">{thread}</div>}
      </div>
    );
  return (
    <ScrollArea className="h-full min-h-0">
      {/* No horizontal padding here: the rows carry it themselves, so the
          current chapter's highlight reaches both edges. */}
      <div ref={listRef} tabIndex={-1} className={`flex flex-col py-4 ${SCROLL_BODY}`}>
        <ReaderTocList
          bookId={book.id}
          entries={entries}
          labels={labels}
          activeIndex={activeIndex}
          revealing={shown}
          onSelect={onChapterSelect}
        />
      </div>
    </ScrollArea>
  );
}
