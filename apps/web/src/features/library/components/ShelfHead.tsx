import { cn } from "@read-aware/ui/cn";
import { CollectionHeader } from "@/features/shelf";
import { usePageTitleInHeader } from "@/features/navigation";
import { useShelfPage } from "../state/shelf-page";
import { useShelfSource } from "../state/shelf-source";
import { ShelfPageTitle } from "./ShelfPageTitle";

/** The head of the library page: what it shows, in a phone's header, and the open collection's name and actions. */
export function ShelfHead() {
  const {
    isReady,
    loadFailure,
    books,
    importingCount = 0,
    collections,
    onRenameCollection,
    onDeleteCollection,
  } = useShelfSource();
  const titleInHeader = usePageTitleInHeader();
  const shelf = useShelfPage();
  if (!shelf) return null;
  const { activeCollection, setActiveCollectionId, place } = shelf.contents;
  const stands = !loadFailure && isReady && (books.length > 0 || importingCount > 0);
  return (
    <>
      <ShelfPageTitle
        title={shelf.title}
        books={books}
        collections={collections}
        activeCollection={activeCollection}
        onOpen={(id) => {
          // What is selected here is out of sight there.
          if (shelf.selecting) shelf.exitSelection();
          shelf.openCollection(id);
        }}
      />
      {stands && activeCollection && (
        <div key={place} className={cn(shelf.moved ? "ra-motion-page-enter" : "ra-motion-fade-in")}>
          <CollectionHeader
            collection={activeCollection}
            count={books.filter((book) => book.collectionId === activeCollection.id).length}
            nameInHeader={titleInHeader}
            onRename={(name) => onRenameCollection(activeCollection.id, name)}
            onDelete={() => {
              onDeleteCollection(activeCollection.id);
              setActiveCollectionId(null);
            }}
          />
        </div>
      )}
    </>
  );
}
