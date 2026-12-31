import type { ComponentProps, Ref } from "react";
import type { LibraryBook } from "@/features/library";
import { PluginSections } from "@/features/plugins";
import { useBookMarks } from "../hooks/useBookMarks";
import { useColophon } from "../hooks/useColophon";
import { BookEndPageView } from "./BookEndPageView";

type Props = Omit<
  ComponentProps<typeof BookEndPageView>,
  "title" | "colophon" | "marks" | "marksError" | "onRetryMarks" | "sections"
> & {
  ref?: Ref<HTMLDivElement>;
  book: LibraryBook;
  /** The language tag of the book's file, where it has one. */
  languageTag: string | null;
};

const NONE: never[] = [];

/** The page after a book's last one, with what this library knows of the reading. */
export function BookEndPage({ book, languageTag, ...view }: Props) {
  const { marks, failed, error, retry } = useBookMarks(book.id);
  const colophon = useColophon(book, languageTag, view.finished, marks ?? NONE);
  return (
    <BookEndPageView
      {...view}
      title={book.title}
      // The marks are part of what it says: it is set once, not set and then set again.
      colophon={marks ? colophon : null}
      marks={marks?.length ?? 0}
      marksError={failed ? { error } : null}
      onRetryMarks={retry}
      sections={
        <PluginSections
          place="book-end"
          book={{ id: book.id, title: book.title, author: book.author || undefined }}
          className="w-full max-w-[36rem]"
        />
      }
    />
  );
}
