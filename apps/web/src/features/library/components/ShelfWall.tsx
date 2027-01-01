import { useEffect, useId } from "react";
import { Books } from "@phosphor-icons/react";
import { Body, Button, EmptyState, InlineError, Skeleton } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { usePhoneViewport } from "@read-aware/ui/media";
import { describeError, formatNumber, useTranslation } from "@/i18n";
import { Shelf, SHELF_GRID } from "@/features/shelf";
import { ownLayout } from "@/features/shelf";
import {
  PluginBeside,
  PluginBesideButtons,
  PluginBlockView,
  PluginPlace,
  showPluginFailureToast,
} from "@/features/plugins";
import { useShelfPage } from "../state/shelf-page";
import { useShelfSource } from "../state/shelf-source";

const BESIDE = ["shelf.wall:start", "shelf.wall:end"] as const;

/** The books' column, where something stands beside it. */
const COLUMN = "group-has-[>[data-beside]]/wall:min-w-0 group-has-[>[data-beside]]/wall:flex-1";

/**
 * The books of the library page with everything that takes their place: the
 * skeleton while they are read, the first import, a failed read, nothing left
 * to show.
 */
export function ShelfWall() {
  const { t } = useTranslation(["shelf", "common"]);
  const phone = usePhoneViewport();
  const part = useId();
  const { isReady, loadFailure = null, onRetryLoad, books, importingCount = 0, onImport } = useShelfSource();
  const shelf = useShelfPage();
  const shown = shelf?.contents.selectable;
  const showBooks = shelf?.showBooks;
  useEffect(() => {
    if (!showBooks || !shown) return;
    showBooks(part, shown);
  }, [showBooks, part, shown]);
  useEffect(() => (showBooks ? () => showBooks(part, null) : undefined), [showBooks, part]);
  if (!shelf) return null;
  const { contents, cards, selecting, exitSelection } = shelf;
  const { view, layout, bookIds, activeCollection, alone, filtered, visible, sections, place } = contents;
  const shelfBooks = activeCollection
    ? contents.shelfBooks.filter(({ collectionId }) => collectionId === activeCollection.id)
    : contents.shelfBooks;

  // Not an empty library: what it holds is unknown until a read succeeds.
  if (loadFailure) return <LoadFailure error={loadFailure.error} onRetry={onRetryLoad} />;
  if (isReady && books.length === 0 && importingCount === 0)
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
    <>
      {isReady && !activeCollection && !alone && <PluginPlace place="shelf.wall:above" className="pb-8" />}
      {phone && <PluginBesideButtons places={BESIDE} />}
      {/* Two columns only while something stands beside the books; otherwise this is not there at all. */}
      <div className="group/wall contents has-[>[data-beside]]:flex has-[>[data-beside]]:flex-1 has-[>[data-beside]]:items-start has-[>[data-beside]]:gap-8 lg:has-[>[data-beside]]:gap-10">
        {!phone && <PluginBeside place="shelf.wall:start" />}
        {!isReady || layout.waiting ? (
          <ShelfSkeleton />
        ) : (
          // Fades in over the skeleton it replaces (same grid geometry), so the
          // ready swap reads as the shelf resolving rather than a hard cut.
          // Opening or leaving a collection or a group remounts it as a new page.
          <div key={place} className={cn(COLUMN, shelf.moved ? "ra-motion-page-enter" : "ra-motion-fade-in")}>
            {filtered && <FilterLine shown={visible.length} count={shelfBooks.length} onClear={contents.clearFilter} />}
            {sections.length === 0 ? (
              <Body size="sm" className="py-16 text-center text-fg-muted">
                {activeCollection ? t("workspace.emptyCollection") : t("workspace.nothingToShow")}
              </Body>
            ) : (
              <>
                {layout.block && (
                  <PluginBlockView
                    block={layout.block}
                    place="shelf.wall:instead"
                    room="covers"
                    books={bookIds}
                    onShown={(view) => layout.answer(view !== null)}
                    onFailure={() => showPluginFailureToast(layout.block?.pluginName)}
                  />
                )}
                {!layout.shown && (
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
              </>
            )}
          </div>
        )}
        {!phone && <PluginBeside place="shelf.wall:end" />}
      </div>
    </>
  );
}

/** Skeleton shelf mirroring the real grid (see Shelf.tsx), so the load reads as the shelf taking shape rather than a bare loading notice. */
export function ShelfSkeleton() {
  return (
    <div className={cn(COLUMN, SHELF_GRID)}>
      {Array.from({ length: 12 }).map((_, index) => (
        <div key={index} className="space-y-2.5">
          <Skeleton variant="rectangular" className="aspect-[2/3] w-full rounded-mark" />
          <Skeleton variant="text" className="w-3/4" />
        </div>
      ))}
    </div>
  );
}

/** What a filter leaves of the books here, and the way back to all of them, whatever set it. */
function FilterLine({ shown, count, onClear }: { shown: number; count: number; onClear: () => void }) {
  const { t } = useTranslation("shelf");
  return (
    <p className="-mt-1 flex flex-wrap items-center gap-x-3 pb-5 font-sans text-label text-fg-muted" role="status">
      <span className="tabular-nums">{t("workspace.filtered", { shown: formatNumber(shown), count })}</span>
      <Button variant="link" size="sm" onClick={onClear}>
        {t("workspace.showAll")}
      </Button>
    </p>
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
