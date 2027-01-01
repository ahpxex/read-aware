import { useEffect } from "react";
import { Books } from "@phosphor-icons/react";
import { Body, Button, EmptyState, InlineError, Skeleton } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { Shelf, SHELF_GRID } from "@/features/shelf";
import { ownLayout } from "@/features/shelf";
import { PluginSections } from "@/features/plugins";
import { useShelfPage } from "../state/shelf-page";
import { useShelfSource } from "../state/shelf-source";

const PART = "shelf.wall";

/**
 * The books of the library page with everything that takes their place: the
 * skeleton while they are read, the first import, a failed read, nothing left
 * to show.
 */
export function ShelfWall() {
  const { t } = useTranslation(["shelf", "common"]);
  const { isReady, loadFailure = null, onRetryLoad, books, importingCount = 0, onImport } = useShelfSource();
  const shelf = useShelfPage();
  const shown = shelf?.contents.selectable;
  const showBooks = shelf?.showBooks;
  useEffect(() => {
    if (!showBooks || !shown) return;
    showBooks(PART, shown);
  }, [showBooks, shown]);
  useEffect(() => (showBooks ? () => showBooks(PART, null) : undefined), [showBooks]);
  if (!shelf) return null;
  const { contents, cards, selecting, exitSelection } = shelf;
  const { view, activeCollection, alone, sections, place } = contents;

  // Not an empty library: what it holds is unknown until a read succeeds.
  if (loadFailure) return <LoadFailure error={loadFailure.error} onRetry={onRetryLoad} />;
  if (!isReady)
    return (
      // Skeleton shelf mirroring the real grid (see Shelf.tsx), so the load
      // reads as the shelf taking shape rather than a bare loading notice.
      <div className={SHELF_GRID}>
        {Array.from({ length: 12 }).map((_, index) => (
          <div key={index} className="space-y-2.5">
            <Skeleton variant="rectangular" className="aspect-[2/3] w-full rounded-mark" />
            <Skeleton variant="text" className="w-3/4" />
          </div>
        ))}
      </div>
    );
  if (books.length === 0 && importingCount === 0)
    return (
      <div className="ra-motion-fade-in flex flex-1 items-center justify-center py-16">
        <EmptyState
          icon={<Books className="size-12 text-fg-subtle" weight="thin" />}
          title={t("workspace.emptyTitle")}
          // One call to action. Folder import is occasional and lives in the
          // header's More menu, the command palette and folder drag-and-drop.
          action={
            <Button size="sm" onClick={onImport}>
              {t("actions.import")}
            </Button>
          }
        />
      </div>
    );

  return (
    // Fades in over the skeleton it replaces (same grid geometry), so the
    // ready swap reads as the shelf resolving rather than a hard cut.
    // Opening or leaving a collection or a group remounts it as a new page.
    <div key={place} className={shelf.moved ? "ra-motion-page-enter" : "ra-motion-fade-in"}>
      {!activeCollection && !alone && <PluginSections place="shelf" className="pb-8" />}
      {sections.length === 0 ? (
        <Body size="sm" className="py-16 text-center text-fg-muted">
          {activeCollection ? t("workspace.emptyCollection") : t("workspace.nothingToShow")}
        </Body>
      ) : (
        <Shelf
          sections={sections}
          layout={ownLayout(view.layout)}
          onNarrow={(section) => {
            // What is selected here is out of sight there.
            if (selecting) exitSelection();
            contents.narrow(section);
          }}
          narrowed={alone !== undefined}
          {...cards}
        />
      )}
    </div>
  );
}

/** The shelf's place while the store cannot be read: why, and a retry when one can help. */
function LoadFailure({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation(["shelf", "common"]);
  const failure = describeError(error);
  return (
    <div className="ra-motion-fade-in flex flex-1 items-center justify-center py-16">
      <InlineError
        className="w-full max-w-md"
        title={t("workspace.loadFailed")}
        onRetry={failure.retryable ? onRetry : undefined}
        retryLabel={t("common:errorBoundary.retry")}
      >
        {failure.body}
      </InlineError>
    </div>
  );
}
