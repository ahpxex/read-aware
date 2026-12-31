import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Spinner } from "@read-aware/ui";
import { useMediaQuery } from "@read-aware/ui/media";
import { useAtomValue } from "jotai";
import { useTranslation } from "@/i18n";
import type { BookFormat, LibraryBook, ReaderProgress } from "@/features/library/lib/library-types";
import type { ReaderLoadError } from "../hooks/useReaderSession";
import { useReaderPalette } from "@/features/settings/hooks/useReaderPalette";
import { readerTextMargins, readingModeForBook } from "@/features/settings";
import { useDelayedFlag } from "@/hooks/useDelayedFlag";
import { isDarkPalette } from "../lib/fixed-layout-colors";
import { SLOW_OPEN_MS } from "../lib/slow-open";
import { useReadingModeControl } from "../hooks/useReadingModeControl";
import { pageContentStatusAtom } from "../state/page-content";
import { useReadingModeSupport } from "../hooks/useReadingModeSupport";
import { useImmersiveWindowControls } from "../hooks/useImmersiveWindowControls";
import { useReaderAppearance } from "../hooks/useReaderAppearance";
import { useReaderFocusTarget } from "../hooks/useReaderFocusTarget";
import { useReadingTimeTracker } from "../hooks/useReadingTimeTracker";
import { useSyncedPositionOffer } from "../hooks/useSyncedPositionOffer";
import { useBookRemoval } from "../hooks/useBookRemoval";
import { FoliateReaderView } from "./FoliateReaderView";
import { ReaderShellOverlay } from "./ReaderShellOverlay";
import { BookChatProvider } from "@/features/ai";
import { useReaderDockReservation } from "../hooks/useReaderDockReservation";
import { useReaderHeaderPinned } from "../hooks/useReaderPins";
import { useReaderResponsiveLayout } from "../hooks/useReaderResponsiveLayout";
import { ReaderHeaderFooter, type StripChapter } from "./ReaderHeaderFooter";
import { ReaderFailureView } from "./ReaderFailureView";
import { resolveHeaderFooterLayout } from "../lib/header-footer-layout";
import { findTocIndexForHref } from "../lib/epub-utils";
import { chapterSpanAt } from "../lib/reading-cursor";
import { createPageTurns } from "../lib/turning-pages";
import { createScrollMotion } from "../lib/scroll-motion";
import { pluginsReadyAtom, readerStatusAtom } from "@/features/plugins/runtime";
import { headerFooterSettingsAtom } from "@/state/ui";
import { isMobileOS } from "@/platform/environment";
import { readerRecoveryAction } from "../lib/reader-failure";
import type { LoadedBook, ReadingCursor, TocEntry } from "../lib/reader-types";
import type { ReadingPageLocator } from "../lib/reading-pagination";
import { isFixedLayoutFormat, type FoliateBook } from "../lib/foliate-engine";
import type { DomainActor } from "@/platform/domain-actor";

type ReaderWorkspaceProps = {
  selectedBook: LibraryBook;
  readerSource: { format: BookFormat; data: LoadedBook } | null;
  readerLoadError: ReaderLoadError | null;
  isReaderLoading: boolean;
  readerToc: TocEntry[];
  currentChapterHref: string | null;
  chapterNavigationRequest: {
    href: string;
    requestId: number;
  } | null;
  annotationNavigationRequest: {
    cfiRange: string;
    requestId: number;
  } | null;
  fractionNavigationRequest: {
    fraction: number;
    requestId: number;
  } | null;
  overlayVisible: boolean;
  overlayOrigin: DomainActor;
  selectedEpubProgress: ReaderProgress | null;
  readerProgress: number | undefined;
  currentPage: number;
  totalPages: number;
  onCloseReader: () => void;
  onRetryOpen: (book: LibraryBook) => void;
  /** Open the import picker — re-importing the same file heals a book whose
   *  bytes never reached this device (sha-keyed dedup binds them back). */
  onReimportBook: () => void;
  /** Opens the Account page, where a device whose sync session died signs in again. */
  onOpenSyncAccount: () => void;
  onToggleShell: () => void;
  onHideShell: (origin?: DomainActor) => void;
  onReaderPageChange: (current: number, total: number) => void;
  onEpubProgressChange: (progress: ReaderProgress) => void;
  onReaderFractionChange: (fraction: number) => void;
  onSeek: (fraction: number) => void;
  onTocChange: (entries: TocEntry[]) => void;
  onCurrentChapterChange: (href: string | null) => void;
  onBookReady: (book: LibraryBook, foliateBook: FoliateBook) => void;
  onChapterSelect: (href: string) => void;
  onAnnotationSelect: (cfiRange: string, options?: { keepControls?: boolean }) => void;
  /**
   * The reader holds this book ready behind the shelf and nobody is reading
   * it (see FoliateReaderView's `standby`). Only the engine is mounted: no
   * chrome, no page strips, no reading time, no mode, and the window keeps
   * its own controls.
   */
  standby?: boolean;
  /** The standing book could not be made ready; let go of it. */
  onStandbyFailure?: () => void;
};

export function ReaderWorkspace({
  selectedBook,
  readerSource,
  readerLoadError,
  isReaderLoading,
  readerToc,
  currentChapterHref,
  chapterNavigationRequest,
  annotationNavigationRequest,
  fractionNavigationRequest,
  overlayVisible,
  overlayOrigin,
  selectedEpubProgress,
  readerProgress,
  currentPage,
  totalPages,
  onCloseReader,
  onRetryOpen,
  onReimportBook,
  onOpenSyncAccount,
  onToggleShell,
  onHideShell,
  onReaderPageChange,
  onEpubProgressChange,
  onReaderFractionChange,
  onSeek,
  onTocChange,
  onCurrentChapterChange,
  onBookReady,
  onChapterSelect,
  onAnnotationSelect,
  standby = false,
  onStandbyFailure,
}: ReaderWorkspaceProps) {
  const { t } = useTranslation(["reader", "common"]);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  useReaderFocusTarget(selectedBook.id, "content", workspaceRef);
  // The room the open docks take beside the page, decided before the chrome
  // mounts so a book reopening with a dock open lays out once.
  const docks = useReaderDockReservation(selectedBook.id, workspaceRef);
  // A pinned top bar stays on screen, so the page starts below it; known
  // before the chrome mounts for the same reason as the docks' room.
  const headerPinned = useReaderHeaderPinned();
  const { exclusive: isPhone } = useReaderResponsiveLayout();
  const { effective: readerSettings } = useReaderAppearance(selectedBook.id);
  const readerPalette = useReaderPalette(readerSettings.theme);
  const themeBg = readerPalette.bg;
  // The header/footer strips paint with the page palette and stand in for the
  // status bar the immersive mobile reader hides. Battery is offered only
  // where the host can report one.
  const headerFooterSettings = useAtomValue(headerFooterSettingsAtom);
  // A scrolled book gives them up for the text unless the reader wants them there.
  const withoutStrips =
    readingModeForBook(readerSettings, isFixedLayoutFormat(selectedBook.format)) === "scroll" &&
    !readerSettings.scrollHeaderFooter;
  const readerStatus = useAtomValue(readerStatusAtom);
  const pluginsReady = useAtomValue(pluginsReadyAtom);
  const headerFooterLayout = useMemo(
    () =>
      resolveHeaderFooterLayout(headerFooterSettings, {
        batteryAvailable: isMobileOS(),
        pluginItems: pluginsReady ? new Set(readerStatus.map(({ key }) => key)) : null,
        without: withoutStrips,
      }),
    [headerFooterSettings, withoutStrips, readerStatus, pluginsReady],
  );
  const chapterAt = useCallback(
    (href: string | null): StripChapter | null => {
      const entry = readerToc[findTocIndexForHref(readerToc, href)];
      return entry ? { title: entry.label, span: chapterSpanAt(readerToc, href) } : null;
    },
    [readerToc],
  );
  const [pageTurns] = useState(createPageTurns);
  const [scrollMotion] = useState(createScrollMotion);
  const recovery = readerLoadError ? readerRecoveryAction(readerLoadError) : null;
  const recoveryAction =
    recovery === "retry"
      ? { label: t("tryAgain"), onClick: () => onRetryOpen(selectedBook) }
      : recovery === "import"
        ? { label: t("fileMissing.reimport"), onClick: onReimportBook }
        : recovery === "account"
          ? { label: t("fileMissing.openAccount"), onClick: onOpenSyncAccount }
          : undefined;
  // Only surface the source loader once opening is genuinely slow, so fast opens
  // show nothing (themed background) instead of a flashed line of text.
  const showSourceLoader = useDelayedFlag(!readerSource && !readerLoadError, SLOW_OPEN_MS);

  const headerVisible = !isReaderLoading && overlayVisible;
  // The chrome (toolbars, every panel, the book's conversation) is more to
  // mount than the page is to open, and it starts out hidden. Opening a book
  // commits the page; the chrome follows in a deferred render right behind
  // it, which React slices and lets the page's own work interrupt.
  const chromeMounted = useDeferredValue(!standby, false);
  // Hide the native traffic lights only during true immersive reading (book
  // rendered, header dismissed). While the book is still loading or errored
  // there's no immersive view yet, so keep the window controls reachable.
  useImmersiveWindowControls(standby || overlayVisible || headerPinned || !readerSource, isDarkPalette(readerPalette));

  // The official plugin supplies unit segmentation; the host still owns
  // the engine bridge and every control. State lives here so the shell header
  // and reader view (wash + floating bar + shortcuts) stay in sync. The mode is
  // sticky per book — closing a book (or the app) mid-navigation and reopening
  // it resumes unit-by-unit reading where it stopped (the resting
  // unit itself is restored by useTextUnitNavigator from the same store).
  // It needs running text: a PDF with a text layer has it, a scan or a comic
  // does not (see useReadingModeSupport).
  const [isFixedLayout, setIsFixedLayout] = useState(false);
  // The strips stand in line with the text where they turn with it, and on a
  // phone or tablet always: its margin is close enough to theirs for a few
  // pixels between them to look like a mistake.
  const reflowsInPages = !isFixedLayout && readerSettings.readingMode !== "scroll";
  const portrait = useMediaQuery("(orientation: portrait)");
  const { layout: pageLayout } = useAtomValue(pageContentStatusAtom);
  const stripMargins = useMemo(
    () =>
      reflowsInPages || isMobileOS()
        ? readerTextMargins(readerSettings, readerSettings.readingMode, portrait, pageLayout?.side ? pageLayout : null)
        : undefined,
    [readerSettings, reflowsInPages, portrait, pageLayout],
  );
  const modeSupport = useReadingModeSupport(selectedBook.id, selectedBook.format, isFixedLayout);
  // The open book's page count by position, for the progress bar's readout.
  const [pageLocator, setPageLocator] = useState<ReadingPageLocator | null>(null);
  // Not yet knowing is not a refusal: only a book found unable to host the
  // mode is reported as an unsupported format.
  const modeControl = useReadingModeControl(selectedBook.id, modeSupport !== "unsupported", !standby);
  // A standing reader shows the plain page and the mode resumes with the
  // reading. The mode stays the book's: it is suspended (active, with nothing
  // to run it), never switched off, which would be written as the reader's choice.
  const textUnitMode = standby ? null : modeControl.mode;
  const { setActive: setModeActive } = modeControl;
  const textUnitModeActive = modeControl.request.active;
  const [readingCursor, setReadingCursor] = useState<ReadingCursor | null>(null);
  useEffect(() => {
    setReadingCursor(null);
  }, [selectedBook.id, readerSource]);
  const toggleTextUnitMode = useCallback(() => {
    setModeActive(!textUnitModeActive);
    // Entering the mode is a "start reading" gesture — drop the chrome so the
    // wash and the floating bar take over immediately.
    if (!textUnitModeActive) onHideShell();
  }, [setModeActive, textUnitModeActive, onHideShell]);
  const exitTextUnitMode = useCallback(() => setModeActive(false), [setModeActive]);
  // Another device's newer place in this book, offered while it is read here;
  // the reader goes there only when the reader takes the offer.
  const syncedPosition = useSyncedPositionOffer({
    book: selectedBook,
    cursor: readingCursor,
    toc: readerToc,
    fixedLayout: isFixedLayout,
  });

  // The book removed while it is read here (another device's removal, with a
  // sync): it stays open, offering to keep it, and nothing new is written
  // into it meanwhile. A note being written then is held, and leaving the
  // book shows it instead, until it is saved (the book kept) or discarded.
  const removal = useBookRemoval(selectedBook.id, !standby);
  const heldNote = useRef<(() => void) | null>(null);
  const holdNote = useCallback((show: (() => void) | null) => {
    heldNote.current = show;
  }, []);
  const closeReader = useCallback(() => {
    const show = heldNote.current;
    if (show) show();
    else onCloseReader();
  }, [onCloseReader]);

  // Track active reading time once the book is rendered. Reader relocate/page
  // callbacks bump activity so in-iframe reading isn't mistaken for idle.
  const { recordActivity, readingClock } = useReadingTimeTracker(selectedBook.id, !standby && !!readerSource);
  const handlePageChange = useCallback(
    (current: number, total: number) => {
      recordActivity();
      onReaderPageChange(current, total);
    },
    [recordActivity, onReaderPageChange],
  );
  const handleProgressChange = useCallback(
    (progress: ReaderProgress) => {
      recordActivity();
      onEpubProgressChange(progress);
    },
    [recordActivity, onEpubProgressChange],
  );

  // Where the reader is; until the page reports it, the place it opened at.
  const cursor = readingCursor ?? {
    ...(selectedEpubProgress?.cfi ? { anchor: selectedEpubProgress.cfi } : {}),
    ...(currentChapterHref ? { chapter: currentChapterHref } : {}),
    ...(readerProgress !== undefined ? { bookProgress: readerProgress } : {}),
    ...(totalPages > 0 ? { location: { current: currentPage, total: totalPages } } : {}),
  };

  return (
    // The page's note cards and the panels beside it share the one conversation.
    <BookChatProvider
      bookId={selectedBook.id}
      bookTitle={selectedBook.title}
      readingCursor={cursor}
      active={chromeMounted && !standby}
      // A phone's conversation covers the page; beside the page it stays open.
      onShowPage={isPhone ? onHideShell : undefined}
    >
      <div
        // Deliberately no entrance fade: the shelf dissolves ON TOP of this
        // surface when a book opens (see App.tsx), and a cross-fade only reads
        // cleanly when the incoming layer is already opaque — two simultaneous
        // fades let the body background flash through.
        className="relative h-screen w-full"
        ref={workspaceRef}
        tabIndex={-1}
        style={{ backgroundColor: themeBg }}
      >
        {/* The page column: the window less the pinned top bar above it and the
          docks that sit beside it. The book lays itself out in this box, so
          pinning the bar or opening, closing or resizing a dock reflows the
          text once instead of hiding part of it. */}
        <div
          className="absolute bottom-0"
          style={
            {
              left: docks.left,
              right: docks.right,
              // A dock beside the page covers the inset on its side as well.
              ...(docks.left ? { "--ra-safe-left": "0px" } : {}),
              ...(docks.right ? { "--ra-safe-right": "0px" } : {}),
              // The pinned bar already clears the status bar above the column,
              // so nothing inside the column has that inset left to clear.
              ...(headerPinned
                ? { top: "var(--ra-reader-bar-height)", "--ra-safe-top": "0px", "--ra-safe-top-full": "0px" }
                : { top: 0 }),
            } as CSSProperties
          }
        >
          {readerSource ? (
            <FoliateReaderView
              selectedBook={selectedBook}
              initialBook={readerSource.data}
              readerSettings={readerSettings}
              shellVisible={overlayVisible}
              stripSpace={{ top: headerFooterLayout.header != null, bottom: headerFooterLayout.footer != null }}
              pageTurns={pageTurns}
              scrollMotion={scrollMotion}
              floatingTopBar={!headerPinned && (!isPhone || headerFooterLayout.header != null)}
              onCloseReader={closeReader}
              onRetryOpen={() => onRetryOpen(selectedBook)}
              onContentClick={onToggleShell}
              onContentScroll={onHideShell}
              onReadingActivity={recordActivity}
              readingClock={readingClock}
              onPageChange={handlePageChange}
              onProgressChange={handleProgressChange}
              onFractionChange={onReaderFractionChange}
              onTocChange={onTocChange}
              onCurrentChapterChange={onCurrentChapterChange}
              onReadingCursorChange={setReadingCursor}
              onBookReady={(foliateBook) => onBookReady(selectedBook, foliateBook)}
              onFixedLayoutChange={setIsFixedLayout}
              // A function is the value: the updater form would call it.
              onPageLocatorChange={(pageAt) => setPageLocator(() => pageAt)}
              textUnitModeActive={textUnitModeActive}
              textUnitMode={textUnitMode}
              textUnitModeSupport={modeSupport}
              modeController={modeControl.controller}
              modeRequest={modeControl.request}
              onModeUnitChange={modeControl.setUnit}
              onExitTextUnitMode={exitTextUnitMode}
              onTextUnitModeStep={onHideShell}
              initialProgress={selectedEpubProgress}
              chapterNavigationRequest={chapterNavigationRequest}
              annotationNavigationRequest={annotationNavigationRequest}
              fractionNavigationRequest={fractionNavigationRequest}
              positionRestoreRequest={syncedPosition.restoreRequest}
              standby={standby}
              onStandbyFailure={onStandbyFailure}
              marksPaused={removal.removal !== null}
              onHeldNoteDraft={holdNote}
            />
          ) : null}

          {!readerSource && !standby && (
            <div className="absolute inset-0 flex items-center justify-center bg-paper px-8">
              {readerLoadError ? (
                <ReaderFailureView
                  title={t("openErrorTitle")}
                  bookTitle={selectedBook.title}
                  message={
                    readerLoadError.kind === "generic"
                      ? readerLoadError.message
                      : t(`fileMissing.${readerLoadError.reason}`)
                  }
                  action={recoveryAction}
                  onBack={onCloseReader}
                />
              ) : (
                showSourceLoader && <Spinner size="md" label={t("opening", { name: selectedBook.title })} />
              )}
            </div>
          )}

          {readerSource && !standby && (
            <ReaderHeaderFooter
              layout={headerFooterLayout}
              palette={readerPalette}
              // The bar covers the page's header strip only when it is not pinned above the page.
              dimmed={headerVisible && !headerPinned}
              headerInBarRoom={isMobileOS() && !headerPinned && reflowsInPages}
              sideMargins={stripMargins}
              book={selectedBook}
              chapter={chapterAt(currentChapterHref)}
              chapterAt={chapterAt}
              pageTurns={pageTurns}
              scrollMotion={scrollMotion}
              progress={readerProgress}
              currentPage={currentPage}
              totalPages={totalPages}
            />
          )}
        </div>

        {/* The chrome, its panels and the book's conversation belong to a
          reading: a standing reader mounts none of them. */}
        {chromeMounted && !standby && (
          <ReaderShellOverlay
            visible={headerVisible}
            visibilityOrigin={overlayOrigin}
            onBack={closeReader}
            book={selectedBook}
            progress={readerProgress}
            currentPage={currentPage}
            totalPages={totalPages}
            tocEntries={readerToc}
            currentChapterHref={currentChapterHref}
            readingCursor={cursor}
            onChapterSelect={onChapterSelect}
            onAnnotationSelect={onAnnotationSelect}
            onSeek={onSeek}
            pageAt={pageLocator ?? undefined}
            textUnitMode={textUnitMode}
            textUnitModeActive={textUnitModeActive}
            modeSnapshot={modeControl.snapshot}
            onToggleTextUnitMode={toggleTextUnitMode}
            fixedLayout={isFixedLayout}
            textUnitModeSupported={modeSupport === "supported"}
            docks={docks}
            bookRemoval={
              removal.removal && {
                removedElsewhere: removal.removal.removedElsewhere,
                keeping: removal.keeping,
                failure: removal.keepFailure,
                onKeep: () => void removal.keep(),
              }
            }
            syncedPosition={
              syncedPosition.prompt && {
                place: syncedPosition.prompt.place,
                onGo: syncedPosition.go,
                onDismiss: syncedPosition.dismiss,
              }
            }
          />
        )}
      </div>
    </BookChatProvider>
  );
}
