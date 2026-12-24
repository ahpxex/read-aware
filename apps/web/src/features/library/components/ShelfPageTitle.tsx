import { PageTitle } from "@/features/navigation";
import { useTranslation } from "@/i18n";
import type { Collection, LibraryBook } from "../lib/library-types";

type ShelfPageTitleProps = {
  books: LibraryBook[];
  collections: Collection[];
  activeCollection: Collection | null;
  /** A collection to open, or null for the whole shelf. */
  onOpen: (collectionId: string | null) => void;
};

/** What the shelf shows, in a phone's header: every book, or the open collection; the others are one tap away. */
export function ShelfPageTitle({ books, collections, activeCollection, onOpen }: ShelfPageTitleProps) {
  const { t } = useTranslation(["nav", "shelf"]);
  const allBooks = t("header.back.allBooks");
  const held = new Map<string, number>();
  for (const { collectionId } of books) if (collectionId) held.set(collectionId, (held.get(collectionId) ?? 0) + 1);
  return (
    <PageTitle
      page="shelf"
      text={activeCollection?.name ?? allBooks}
      choice={{
        label: t("shelf:groupSection.collections"),
        value: activeCollection?.id ?? "",
        options: [
          { value: "", label: allBooks, count: books.length },
          ...collections.map(({ id, name }) => ({ value: id, label: name, count: held.get(id) ?? 0 })),
        ],
        onChange: (value) => onOpen(value || null),
      }}
    />
  );
}
