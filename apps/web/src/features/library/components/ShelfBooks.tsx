import { useContext, useEffect, useId, useMemo } from "react";
import { BlockRoomContext } from "@/features/plugins";
import { Shelf, type CoverSize } from "@/features/shelf";
import type { LibraryBook } from "../lib/library-types";
import { useShelfPage } from "../state/shelf-page";
import { useShelfSource } from "../state/shelf-source";

/**
 * Some books, as the shelf shows them (a view's `books`). Where the block that
 * shows them has its page or the covers' place to itself, they are the page's
 * books, to be selected and dragged; anywhere else each of them opens and has
 * its menu.
 */
export function ShelfBooks({
  books: ids,
  layout = "grid",
  size,
}: {
  books: string[];
  layout?: "grid" | "list";
  size?: CoverSize;
}) {
  const { books, openingBookId, onOpenBook, onRemoveBook, onToggleStar, onUpdateBookMetadata } = useShelfSource();
  const page = useShelfPage();
  const own = useContext(BlockRoomContext) !== null ? page : null;
  const byId = useMemo(() => new Map(books.map((book) => [book.id, book])), [books]);
  const shown = useMemo<LibraryBook[]>(() => [...new Set(ids)].flatMap((id) => byId.get(id) ?? []), [ids, byId]);
  const sections = useMemo(
    () => [{ id: "books", label: "", entries: shown.map((book) => ({ kind: "book" as const, book })) }],
    [shown],
  );
  const part = useId();
  const showBooks = own?.showBooks;
  useEffect(() => {
    showBooks?.(part, shown);
  }, [showBooks, part, shown]);
  useEffect(() => (showBooks ? () => showBooks(part, null) : undefined), [showBooks, part]);

  const cards = own?.cards ?? {
    openingBookId,
    onSelect: onOpenBook,
    onRemove: onRemoveBook,
    onToggleStar,
    onUpdateMetadata: onUpdateBookMetadata,
    words: null,
  };
  return shown.length > 0 ? <Shelf fit="part" sections={sections} layout={layout} size={size} {...cards} /> : null;
}
