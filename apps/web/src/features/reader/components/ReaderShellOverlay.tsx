import type { DomainActor } from "@/platform/domain-actor";
import { useCallback, useId, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { useAtomValue } from "jotai";
import type { ReadingModeSnapshot } from "@read-aware/core";
import {
  BookmarkSimple,
  CaretDown,
  CaretLeft,
  ChatCircle,
  ListBullets,
  MagnifyingGlass,
  Notebook,
  PushPin,
  TextAa,
  X,
} from "@phosphor-icons/react";
import { cn } from "@read-aware/ui/cn";
import { useReaderResponsiveLayout } from "../hooks/useReaderResponsiveLayout";
import {
  Body,
  Dialog,
  IconButton,
  Popover,
  Sheet,
  type SheetContent,
  Tooltip,
  iconButtonClassName,
  usePanelSwipeDismiss,
} from "@read-aware/ui";
import { formatPercent, useLocale, useTranslation } from "@/i18n";
import { ChatPanel } from "@/features/ai/components/ChatPanel";
import { useBookAnnotations } from "@/features/annotations/hooks/useBookAnnotations";
import { PlaceThread, useQuestionThreads } from "@/features/ai";
import { useMarkRemoval, type QuestionThread } from "@/features/annotations";
import type { LibraryBook } from "@/features/library/lib/library-types";
import { useBackInterceptor } from "@/hooks/useBackInterceptor";
import { useLingering } from "@/hooks/useLingering";
import { MenuOverflow, type MenuOverflowEntry } from "@/features/menus/components/MenuOverflow";
import { coreMenuMeta } from "@/features/menus/lib/menu-registry";
import {
  CORE_MENU_DEFAULTS,
  CORE_OVERFLOW_DEFAULTS,
  menuConfigAtom,
  pluginMenuId,
  resolveSurfaceLayout,
} from "@/features/menus/state/menu-config";
import { PluginHeaderItem } from "@/features/plugins/components/PluginHeaderItem";
import { PluginReaderPanel } from "@/features/plugins";
import { openHeaderActionDialog } from "@/features/plugins/lib/open-header-action";
import { resolvePluginText } from "@/i18n/plugin-text";
import { renderPluginIcon } from "@/features/plugins/lib/plugin-icons";
import type { RegisteredHeaderAction, RegisteredReaderMode } from "@/features/plugins/lib/plugin-types";
import { headerActionsAtom } from "@/features/plugins/state/plugin-store";
import { findTocIndexForHref, tocLabelForHref } from "../lib/epub-utils";
import type { ReadingCursor } from "../lib/reader-types";
import type { ReadingPageLocator } from "../lib/reading-pagination";
import type { SyncedPlace } from "../lib/synced-position";
import { buildProgressMarks } from "../lib/reader-progress";
import { NO_DOCK_RESERVATION, type ReaderDockReservation } from "../lib/reader-dock-layout";
import { useDockTop } from "../hooks/useDockTop";
import { usePageContentChoice } from "../hooks/usePageContentChoice";
import { useReaderPanels } from "../hooks/useReaderPanels";
import { useReaderPanelSizes } from "../hooks/useReaderPanelSizes";
import { useReaderPins } from "../hooks/useReaderPins";
import { useReaderModeSelection } from "../hooks/useReaderModeSelection";
import type { TocEntry } from "../lib/reader-types";
import { ReaderContentsPanel, type ReaderSideView } from "./ReaderContentsPanel";
import { ReaderSearchPanel } from "./ReaderSearchPanel";
import { ReaderJumpReturn } from "./ReaderJumpReturn";
import { ReaderSyncedPosition } from "./ReaderSyncedPosition";
import { ReaderBookRemoved } from "./ReaderBookRemoved";
import { useJumpReturn } from "../hooks/useJumpReturn";
import { readerToolbarPlacementAtom } from "@/features/menus";
import { type ReaderBookmarks } from "./ReaderBookmarkList";
import { useReaderBookmarks } from "../hooks/useReaderBookmarks";
import { useReaderBookmarkActions } from "../hooks/useReaderBookmarkActions";
import { ReaderProgressScrubber } from "./ReaderProgressScrubber";
import { ReaderResizeHandle } from "./ReaderResizeHandle";
import { ReaderAppearanceMenu } from "./ReaderAppearanceMenu";
import { ReaderAppearancePanel } from "./ReaderAppearancePanel";
import { ReaderModePicker } from "./ReaderModePicker";
import { PageContentHeaderItem } from "./PageContentHeaderItem";
import { PageContentPanel } from "./PageContentPanel";
import { ReaderBottomBar, type ReaderBottomBarDrawer } from "./ReaderBottomBar";
import { useToolbarSlotCapacity } from "../hooks/useToolbarSlotCapacity";
import { contributionText } from "@/i18n/plugin-text";
import { readerChrome } from "../lib/reader-chrome-visibility";

/** How long a dock takes to slide away (its transition below). */
const DOCK_EXIT_MS = 200;

/** Panels a phone opens in the bottom bar's drawer. */
type ReaderDrawer = "appearance";

type ReaderShellOverlayProps = {
  visible: boolean;
  visibilityOrigin?: DomainActor;
  onBack: () => void;
  book: LibraryBook;
  progress?: number;
  currentPage?: number;
  totalPages?: number;
  tocEntries?: TocEntry[];
  currentChapterHref?: string | null;
  readingCursor?: ReadingCursor | null;
  onChapterSelect?: (href: string) => void;
  /** `keepControls` leaves the shell on screen: the reader goes on in the panel they came from. */
  onAnnotationSelect?: (cfiRange: string, options?: { keepControls?: boolean }) => void;
  /** Jump to a position in the book, 0..1 — the progress bar's drag target. */
  onSeek?: (fraction: number) => void;
  /** The open book's page count by position, for the progress bar's readout. */
  pageAt?: ReadingPageLocator;
  /** Installed text-unit mode, if a plugin contributes one. */
  textUnitMode?: RegisteredReaderMode | null;
  textUnitModeActive?: boolean;
  modeSnapshot?: ReadingModeSnapshot;
  onToggleTextUnitMode?: () => void;
  /**
   * The open book is fixed-layout (PDF, comic, pre-paginated EPUB). Its pages
   * cannot re-flow, which rules out both the typography controls and any
   * text-unit mode.
   */
  fixedLayout?: boolean;
  /** The book has running text a text-unit mode can step through (see useReadingModeSupport). */
  textUnitModeSupported?: boolean;
  /** The room the page makes for each open dock (see useReaderDockReservation).
   * A pinned dock with room stays beside the page; any other floats over it. */
  docks?: ReaderDockReservation;
  /** Another device's newer place in the book, on offer (see useSyncedPositionOffer). */
  syncedPosition?: {
    place: SyncedPlace | null;
    onGo: () => void;
    onDismiss: () => void;
  } | null;
  /**
   * The book was removed (on another device, mostly) and is still shown
   * here (see useBookRemoval): the notice offers to keep it, and new
   * bookmarks wait until it is kept.
   */
  bookRemoval?: {
    removedElsewhere: boolean;
    keeping: boolean;
    failure: string | null;
    onKeep: () => void;
  } | null;
};

export function ReaderShellOverlay({
  visible,
  visibilityOrigin,
  onBack,
  book,
  progress,
  currentPage,
  totalPages,
  tocEntries = [],
  currentChapterHref = null,
  readingCursor = null,
  onChapterSelect,
  onAnnotationSelect,
  onSeek,
  pageAt,
  textUnitMode = null,
  textUnitModeActive = false,
  modeSnapshot,
  onToggleTextUnitMode,
  fixedLayout = false,
  textUnitModeSupported = !fixedLayout,
  docks = NO_DOCK_RESERVATION,
  syncedPosition = null,
  bookRemoval = null,
}: ReaderShellOverlayProps) {
  const { t } = useTranslation("reader");
  // A text-unit mode segments running text — there is none to segment in a
  // comic or a scanned PDF.
  const textUnitModeAvailable = textUnitMode !== null && textUnitModeSupported;
  const canSelectMode =
    textUnitModeSupported &&
    modeSnapshot &&
    modeSnapshot.availableModes.length > 0 &&
    (modeSnapshot.availableModes.length > 1 || !textUnitMode);
  const locale = useLocale();
  const bookId = book.id;
  const modeSelection = useReaderModeSelection(bookId, modeSnapshot);
  const title = book.title;
  const percent = progress != null ? Math.min(100, Math.max(0, progress * 100)) : null;
  const hasPages = totalPages != null && totalPages > 0;
  const progressLabel =
    percent != null
      ? hasPages
        ? t("progress", {
            page: currentPage ?? 0,
            total: totalPages,
            percent: formatPercent(percent),
          })
        : formatPercent(percent)
      : null;
  // Chapter ticks for the progress bar, and the labels its scrub readout names.
  const progressMarks = useMemo(() => buildProgressMarks(tocEntries), [tocEntries]);
  // After a jump (a search hit, a note, a chapter, a link, the progress bar):
  // the way back to where the reading stopped.
  const jumpReturn = useJumpReturn(readingCursor, visible);

  // Docked TOC + chat panels persist per book (restored when the book reopens).
  // Phone-width sheets and the appearance popover are transient: they close
  // with the chrome and never come back on their own.
  const { exclusive: isPhone, origin: layoutOrigin } = useReaderResponsiveLayout();
  // Phones put the reader's actions in a bottom toolbar, or in a row under
  // the top bar when the reader prefers every control at the top.
  const toolbarPlacement = useAtomValue(readerToolbarPlacementAtom);
  const toolbarOnTop = isPhone && toolbarPlacement === "top";
  const {
    toc: tocOpen,
    chat: notesOpen,
    appearance: appearanceOpen,
    annotations: annotationsOpen,
    plugin: pluginPanel,
    leftShown,
    rightShown,
    chatFocusRequestId,
    chatFocusOrigin,
    setPanel,
    changePanel,
    setPluginPanel,
  } = useReaderPanels(bookId, visible, isPhone, visibilityOrigin, layoutOrigin, {
    left: docks.left > 0,
    right: docks.right > 0,
  });
  const setTocOpen = (open: boolean) => setPanel("toc", open);
  const setNotesOpen = (open: boolean) => setPanel("chat", open);
  const setAppearanceOpen = (open: boolean) => setPanel("appearance", open);
  const setAnnotationsOpen = (open: boolean) => setPanel("annotations", open);
  // The phone bottom bar's drawer, named by the toolbar icons that open it.
  const drawerId = useId();
  const { sizes, adjust: adjustPanel, persist: persistPanelSizes } = useReaderPanelSizes();
  const { pins, headerPinned, togglePin } = useReaderPins(bookId, visible);

  // Phone-width: the side docks become sheets and the chat a page of its own,
  // so only one can be open at a time and resizing is meaningless.
  // Left panel: the contents ("toc" panel) or the book's notes ("annotations"
  // panel, so agents and plugins opening the notes land there; it wins while
  // both are open), each docked and remembered per book. Right panel ("chat"):
  // the AI conversation. Each view's header button shows it,
  // or hides its panel when that view is already showing.
  const sideOpen = tocOpen || annotationsOpen;
  const sideView: ReaderSideView = annotationsOpen ? "notes" : "contents";
  // The book search: a popup from the header's search button, or a dialog on
  // a phone and when that button sits in "More". Transient, like a menu.
  const [searchOpen, setSearchOpen] = useState(false);
  const toggleContentsSearch = () => setSearchOpen(!searchOpen);

  // Android back gesture: a phone full-screen sheet is a deeper layer, so back
  // closes it (chat first — it renders on top) instead of unwinding the whole
  // reader back to the shelf. Docked desktop/tablet panels don't occlude the
  // page, so there back keeps its usual close-the-book meaning.
  useBackInterceptor(() => {
    if (!visible || !isPhone) return false;
    if (searchOpen) {
      setSearchOpen(false);
      return true;
    }
    if (annotationsOpen && !appearanceOpen && openThread) {
      setOpenedThread(null);
      return true;
    }
    if (appearanceOpen || annotationsOpen) {
      if (appearanceOpen) setAppearanceOpen(false);
      if (annotationsOpen) setAnnotationsOpen(false);
      return true;
    }
    if (notesOpen) {
      setNotesOpen(false);
      return true;
    }
    if (pluginPanel) {
      setPluginPanel(pluginPanel.id, false);
      return true;
    }
    if (tocOpen) {
      setTocOpen(false);
      return true;
    }
    return false;
  });

  // The book's highlights and notes, shown in a popover opened from the header.
  // Observes committed annotation results, including plugin/Agent and remote writes.
  const {
    annotations,
    loadFailed: annotationsLoadFailed,
    loadErrorCode: annotationsLoadErrorCode,
    isLoading: annotationsLoading,
    refresh: refreshAnnotations,
    remove: removeAnnotation,
  } = useBookAnnotations(bookId);
  // The questions asked about the book, listed among its notes.
  const removeMark = useMarkRemoval(removeAnnotation);
  const questionThreads = useQuestionThreads(bookId ? { kind: "book", bookId } : null);
  const notesWithQuestions = useMemo(
    () => [...annotations, ...questionThreads.threads],
    [annotations, questionThreads.threads],
  );
  // The thread open in the notes panel, in place of the list. One whose last
  // question was deleted is gone from the threads, and the list is back.
  const [openedThread, setOpenedThread] = useState<{ id: string; markId: string | null } | null>(null);
  const openThread = openedThread && questionThreads.threads.find((thread) => thread.id === openedThread.id);
  // Kept stable for the same reason as the bookmarks' failure below.
  const marksFailure = useMemo(
    () => (annotationsLoadFailed ? { cause: { code: annotationsLoadErrorCode }, onRetry: refreshAnnotations } : null),
    [annotationsLoadFailed, annotationsLoadErrorCode, refreshAnnotations],
  );
  const activeTocIndex = findTocIndexForHref(tocEntries, currentChapterHref);
  const currentChapterLabel = activeTocIndex >= 0 ? (tocEntries[activeTocIndex]?.label ?? null) : null;

  // The book's bookmarks live in the notes list; the contents search finds them too.
  const {
    bookmarks,
    failed: bookmarksFailed,
    error: bookmarksError,
    retry: retryBookmarks,
  } = useReaderBookmarks(bookId);
  // Kept stable across the page turns that re-render the overlay, so the search results are not rebuilt.
  const bookmarksFailure = useMemo(
    () => (bookmarksFailed ? { cause: { error: bookmarksError }, onRetry: retryBookmarks } : null),
    [bookmarksFailed, bookmarksError, retryBookmarks],
  );
  const chapterLabel = useCallback((href: string) => tocLabelForHref(tocEntries, href), [tocEntries]);
  const bookmarksPaused = bookRemoval !== null;
  const bookmarkActions = useReaderBookmarkActions(chapterLabel, bookmarksPaused);
  const bookmarkSection: ReaderBookmarks = {
    bookmarks,
    failed: bookmarksFailed,
    error: bookmarksError,
    onRetry: retryBookmarks,
    onOpen: (bookmark) => void bookmarkActions.open(bookmark),
    onRename: bookmarkActions.rename,
    onRemove: (bookmark) => void bookmarkActions.remove(bookmark),
  };

  // User-arranged right cluster (settings → Menus).
  const { t: tMenus } = useTranslation("settings");
  const menuConfig = useAtomValue(menuConfigAtom);
  const readerPluginActions = useAtomValue(headerActionsAtom).filter(
    (action) =>
      action.surface === "reader" &&
      action.state?.visible !== false &&
      // Fixed pages have no room among their text.
      !(action.pageContent && fixedLayout),
  );
  const readerCoreItems = CORE_MENU_DEFAULTS.readerHeader.filter(
    (id) => id !== "core:navigator" || textUnitMode !== null || canSelectMode,
  );
  const readerLayout = resolveSurfaceLayout(menuConfig.readerHeader, [
    ...readerCoreItems,
    ...readerPluginActions.map((action) => pluginMenuId(action.key)),
  ]);
  // Phones arrange their own bottom toolbar (Settings → Menus), contents and
  // notes included; back and the overflow menu stay fixed in the top bar.
  const toolbarLayout = resolveSurfaceLayout(
    menuConfig.readerToolbar,
    [
      ...[...CORE_MENU_DEFAULTS.readerToolbar, ...CORE_OVERFLOW_DEFAULTS.readerToolbar].filter(
        (id) => id !== "core:navigator" || textUnitMode !== null || canSelectMode,
      ),
      ...readerPluginActions.map((action) => pluginMenuId(action.key)),
    ],
    { defaultOverflowIds: CORE_OVERFLOW_DEFAULTS.readerToolbar },
  );

  // An overflowed header search button has no anchor for its popup.
  const searchDialog = !isPhone && !readerLayout.visible.includes("core:find");
  // Phone sheets rise from the bottom edge: the contents, the notes and the
  // book search are tall, and the reader's bars step aside for them;
  // appearance is the bottom bar's own drawer, or a short sheet when the
  // toolbar sits at the top. The chat rises from there too, as a page of its
  // own over the bars. A pinned top bar or dock stays without the chrome.
  const { phoneSheet, barsVisible, topBarShown, searchShown, sideShown, chatShown, chatPageShown, pluginShown } =
    readerChrome({
      isPhone,
      visible,
      headerPinned,
      leftShown,
      rightShown,
      searchOpen,
      searchDialog,
      sideOpen,
      sideView,
      chatOpen: notesOpen,
      pluginOpen: pluginPanel !== null,
      appearanceOpen,
      toolbarOnTop,
    });
  // A header button shows its panel, or hides it when it is already on
  // screen. An open panel the hidden chrome keeps off screen is shown: opening
  // goes through the panel service, which reveals the chrome first.
  // The panel service runs one change at a time, so a switch that touches
  // both left panels opens the target view first and only then closes the
  // other: the panel never slides shut between the two.
  const closeSide = () => {
    void (annotationsOpen ? changePanel("annotations", false) : Promise.resolve(true)).then(() => {
      if (tocOpen) setTocOpen(false);
    });
  };
  const toggleSide = (view: ReaderSideView) => {
    if (sideShown(view)) return closeSide();
    if (view === "notes") {
      void changePanel("annotations", true).then((opened) => {
        if (opened && tocOpen) setTocOpen(false);
      });
      return;
    }
    void changePanel("toc", true).then((opened) => {
      if (opened && annotationsOpen) setAnnotationsOpen(false);
    });
  };
  const toggleToc = () => toggleSide("contents");
  const toggleNotesView = () => toggleSide("notes");

  const toggleNotes = () => setNotesOpen(!chatShown);

  // A plugin's panel stands in the chat's place, and keeps its content while
  // it slides away; the chat takes the place over at once.
  const leavingPanel = useLingering(pluginPanel, DOCK_EXIT_MS);
  const pluginInPlace = pluginPanel ?? (notesOpen ? null : leavingPanel);
  const pluginPanelTitle = pluginInPlace?.action ? contributionText(pluginInPlace.action.title) : "";
  const closePluginPanel = () => {
    if (pluginPanel) setPluginPanel(pluginPanel.id, false);
  };
  // A page content chosen from "More", where no popup can hang from its button.
  const [pageContentDialog, setPageContentDialog] = useState<string | null>(null);
  const { placements: pageContentPlaces } = usePageContentChoice(bookId);
  const pageContentAction = readerPluginActions.find((action) => action.key === pageContentDialog);
  const bookInput = { id: book.id, title: book.title, author: book.author };
  /** What a header item needs to show or hide its own panel. */
  const panelOf = (action: RegisteredHeaderAction) => {
    const shown = pluginShown && pluginPanel?.id === action.key;
    return { shown, toggle: () => setPluginPanel(action.key, !shown) };
  };
  const pluginPanelBody = pluginInPlace && (
    <PluginReaderPanel
      key={`${bookId}:${pluginInPlace.id}`}
      action={pluginInPlace.action}
      book={bookInput}
      shown={pluginShown}
      sheet={isPhone}
      onClose={closePluginPanel}
    />
  );

  // The side panel's content: docked at the left edge on wider screens, in a
  // tall sheet on a phone.
  const sidePanel = (view: ReaderSideView) => (
    <ReaderContentsPanel
      bookId={bookId}
      shown={sideShown(view)}
      view={view}
      notes={{
        annotations: notesWithQuestions,
        loadFailed: annotationsLoadFailed,
        loadErrorCode: annotationsLoadErrorCode,
        isLoading: annotationsLoading || questionThreads.isLoading,
        onRetryLoad: () => refreshAnnotations(),
        tocEntries,
        onNavigate: (cfiRange) => {
          onAnnotationSelect?.(cfiRange);
          closeTocSheetOnPhone();
        },
        onDelete: removeMark,
        questions: {
          failure: questionThreads.loadFailure,
          onRetry: questionThreads.retryLoad,
          onOpen: openQuestionThread,
          onDelete: questionThreads.remove,
          marks: questionThreads.marks,
          onOpenMark: (mark) => openQuestionThread(mark.thread, mark.id),
          onDeleteMark: questionThreads.unmark,
        },
        bookmarks: {
          ...bookmarkSection,
          onOpen: (bookmark) => {
            void bookmarkActions.open(bookmark).then((moved) => {
              if (moved) closeTocSheetOnPhone();
            });
          },
        },
      }}
      thread={
        openThread && (
          <PlaceThread
            key={`${openThread.id}:${openedThread.markId ?? ""}`}
            thread={openThread}
            chapterLabel={(openThread.chapterHref && chapterLabel(openThread.chapterHref)) || null}
            markId={openedThread.markId}
            onBack={() => setOpenedThread(null)}
            onShowPassage={(cfiRange) => {
              onAnnotationSelect?.(cfiRange, { keepControls: !isPhone });
              closeTocSheetOnPhone();
            }}
          />
        )
      }
      entries={tocEntries}
      activeIndex={activeTocIndex}
      onChapterSelect={(href) => {
        onChapterSelect?.(href);
        closeTocSheetOnPhone();
      }}
    />
  );
  const searchPanel = ({
    showCancel = false,
    className = "min-h-0 flex-1",
    focusRestored = true,
  }: {
    showCancel?: boolean;
    className?: string;
    focusRestored?: boolean;
  } = {}) => (
    <ReaderSearchPanel
      bookId={bookId}
      shown={searchShown}
      showCancel={showCancel}
      focusRestored={focusRestored}
      className={className}
      entries={tocEntries}
      annotations={annotations}
      bookmarks={bookmarks ?? []}
      bookmarksFailure={bookmarksFailure}
      marksFailure={marksFailure}
      onClose={() => setSearchOpen(false)}
      onChapterSelect={onChapterSelect}
      onAnnotationSelect={onAnnotationSelect}
      onBookmarkSelect={bookmarkActions.open}
      onJumped={() => setSearchOpen(false)}
    />
  );
  const coreReaderNodes: Record<string, React.ReactNode | null> = {
    "core:bookmark": (
      <Tooltip
        content={bookmarksPaused ? t("bookRemoved.marksPaused") : t("addBookmark")}
        side="bottom"
        className="pointer-events-auto"
      >
        <IconButton
          size="sm"
          label={t("addBookmark")}
          disabled={bookmarksPaused}
          onClick={() => void bookmarkActions.add()}
          icon={<BookmarkSimple size={18} aria-hidden="true" />}
        />
      </Tooltip>
    ),
    "core:find": (
      <Popover
        key="find"
        open={searchOpen}
        onOpenChange={setSearchOpen}
        align="right"
        className="pointer-events-auto"
        triggerLabel={t("contentsSearchLabel")}
        triggerTooltip={t("contentsSearchLabel")}
        triggerTooltipAlign="end"
        triggerPressed={searchOpen}
        triggerClassName={cn(iconButtonClassName({ size: "sm" }), searchOpen && "text-fg")}
        trigger={<MagnifyingGlass size={18} weight={searchOpen ? "bold" : "regular"} aria-hidden="true" />}
        panelClassName="flex max-h-[min(36rem,75vh)] w-[min(28rem,calc(100vw-2rem))] flex-col overflow-hidden p-0"
      >
        {searchPanel()}
      </Popover>
    ),
    "core:navigator":
      textUnitModeAvailable || canSelectMode ? (
        <div className="flex items-center gap-1">
          {textUnitModeAvailable && textUnitMode ? (
            <Tooltip
              content={resolvePluginText(textUnitMode.copy.title, locale)}
              side="bottom"
              className="pointer-events-auto"
            >
              <IconButton
                size="sm"
                label={resolvePluginText(
                  textUnitModeActive ? textUnitMode.copy.exit : textUnitMode.copy.enable,
                  locale,
                )}
                aria-pressed={textUnitModeActive}
                onClick={onToggleTextUnitMode}
                className={cn(textUnitModeActive && "text-fg")}
                icon={renderPluginIcon(textUnitMode.icon, 18, textUnitModeActive ? "bold" : "regular")}
              />
            </Tooltip>
          ) : null}
          {canSelectMode && modeSnapshot && <ReaderModePicker key={bookId} mode={modeSnapshot} {...modeSelection} />}
        </div>
      ) : null,
    "core:appearance": (
      <ReaderAppearanceMenu
        bookId={bookId}
        fixedLayout={fixedLayout}
        open={appearanceOpen}
        onOpenChange={setAppearanceOpen}
      />
    ),
    "core:chat": (
      <Tooltip content={t("chat")} side="bottom" className="pointer-events-auto">
        <IconButton
          size="sm"
          label={t("chat")}
          aria-pressed={chatShown}
          onClick={toggleNotes}
          className={cn(chatShown && "text-fg")}
          icon={<ChatCircle size={18} weight={chatShown ? "bold" : "regular"} aria-hidden="true" />}
        />
      </Tooltip>
    ),
  };

  const coreReaderRun: Record<string, (() => void) | undefined> = {
    "core:toc": toggleToc,
    "core:find": toggleContentsSearch,
    "core:bookmark": () => void bookmarkActions.add(),
    "core:notes": toggleNotesView,
    "core:navigator": textUnitModeAvailable ? onToggleTextUnitMode : undefined,
    "core:chat": toggleNotes,
    "core:appearance": () => setAppearanceOpen(true),
  };
  const menuSurface = isPhone ? "readerToolbar" : "readerHeader";
  // The reading-mode provider picker as a whole "More" row of its own.
  const modePickerRow: MenuOverflowEntry | null =
    canSelectMode && modeSnapshot
      ? {
          id: "core:navigator:provider",
          row: <ReaderModePicker key={bookId} variant="menuItem" mode={modeSnapshot} {...modeSelection} />,
        }
      : null;
  // One arranged item can become several rows: the reading-mode slot holds a
  // toggle AND a provider picker, two actions that each get their own row.
  const toOverflowEntries = (id: string): MenuOverflowEntry[] => {
    if (id.startsWith("plugin:")) {
      const action = readerPluginActions.find((entry) => pluginMenuId(entry.key) === id);
      if (!action) return [];
      return [
        {
          id,
          label: contributionText(action.title),
          disabled: action.state?.enabled === false,
          checked: action.pageContent
            ? pageContentPlaces.has(action.pageContent)
            : action.presentation === "panel"
              ? panelOf(action).shown
              : action.state?.checked,
          icon: renderPluginIcon(action.icon, 16),
          run: () => {
            if (action.pageContent) setPageContentDialog(action.key);
            else if (action.presentation === "panel") panelOf(action).toggle();
            else void openHeaderActionDialog(action, { book: bookInput });
          },
        },
      ];
    }
    const meta = coreMenuMeta(menuSurface, id);
    if (!meta) return [];
    const picker = id === "core:navigator" && modePickerRow ? [modePickerRow] : [];
    const run = coreReaderRun[id];
    if (!run) return picker;
    const actionEntry: MenuOverflowEntry = {
      id,
      label:
        id === "core:navigator" && textUnitMode
          ? resolvePluginText(textUnitMode.copy.menuLabel, locale)
          : String(tMenus(`menus.items.${meta.labelKey}` as never)),
      icon:
        id === "core:navigator" && textUnitMode ? (
          renderPluginIcon(textUnitMode.icon, 16)
        ) : (
          <meta.Icon size={16} weight="regular" aria-hidden="true" />
        ),
      run,
      disabled: id === "core:bookmark" && bookmarksPaused ? true : undefined,
      checked: id === "core:navigator" && textUnitModeAvailable ? textUnitModeActive : undefined,
    };
    return [actionEntry, ...picker];
  };
  const readerOverflowEntries = readerLayout.overflow.flatMap(toOverflowEntries);

  // Phone widths: the arranged toolbar items render in order while they fit
  // the width; the rest, and everything arranged into overflow, sit behind
  // the top bar's "More".
  const { rowRef: toolbarRowRef, capacity: toolbarCapacity } = useToolbarSlotCapacity(isPhone);
  const toolbarInline = toolbarLayout.visible.slice(0, toolbarCapacity);
  // The slot holds the text-unit toggle; the mode provider picker that
  // shares it in the header moves into the menu.
  const toolbarModePickerEntry =
    toolbarInline.includes("core:navigator") && textUnitModeAvailable ? modePickerRow : null;
  const toolbarOverflowEntries = [
    ...[...toolbarLayout.visible.slice(toolbarInline.length), ...toolbarLayout.overflow].flatMap(toOverflowEntries),
    ...(toolbarModePickerEntry ? [toolbarModePickerEntry] : []),
  ];
  const toolbarNode = (id: string): ReactNode => {
    if (id.startsWith("plugin:")) {
      const action = readerPluginActions.find((entry) => pluginMenuId(entry.key) === id);
      if (action?.pageContent)
        return <PageContentHeaderItem key={id} variant="toolbar" action={action} book={bookInput} />;
      return action ? (
        <PluginHeaderItem
          key={id}
          variant="toolbar"
          action={action}
          input={{ book: bookInput }}
          panel={panelOf(action)}
          buttonClassName="pointer-events-auto"
        />
      ) : null;
    }
    switch (id) {
      case "core:toc":
        return (
          <IconButton
            key={id}
            size="toolbar"
            label={t("tableOfContents")}
            aria-pressed={sideShown("contents")}
            onClick={toggleToc}
            className={cn(sideShown("contents") && "text-fg")}
            icon={<ListBullets size={20} weight={sideShown("contents") ? "bold" : "regular"} aria-hidden="true" />}
          />
        );
      case "core:notes":
        return (
          <IconButton
            key={id}
            size="toolbar"
            label={t("notes")}
            aria-pressed={sideShown("notes")}
            onClick={toggleNotesView}
            className={cn(sideShown("notes") && "text-fg")}
            icon={<Notebook size={20} weight={sideShown("notes") ? "bold" : "regular"} aria-hidden="true" />}
          />
        );
      case "core:navigator":
        if (textUnitModeAvailable && textUnitMode) {
          return (
            <IconButton
              key={id}
              size="toolbar"
              label={resolvePluginText(textUnitModeActive ? textUnitMode.copy.exit : textUnitMode.copy.enable, locale)}
              aria-pressed={textUnitModeActive}
              onClick={onToggleTextUnitMode}
              className={cn(textUnitModeActive && "text-fg")}
              icon={renderPluginIcon(textUnitMode.icon, 20, textUnitModeActive ? "bold" : "regular")}
            />
          );
        }
        return canSelectMode && modeSnapshot ? (
          <ReaderModePicker key={`${id}:${bookId}`} variant="toolbar" mode={modeSnapshot} {...modeSelection} />
        ) : null;
      case "core:bookmark":
        return (
          <IconButton
            key={id}
            size="toolbar"
            label={t("addBookmark")}
            disabled={bookmarksPaused}
            onClick={() => void bookmarkActions.add()}
            icon={<BookmarkSimple size={20} aria-hidden="true" />}
          />
        );
      case "core:find":
        return (
          <IconButton
            key={id}
            size="toolbar"
            label={t("contentsSearchLabel")}
            aria-pressed={searchOpen}
            onClick={toggleContentsSearch}
            className={cn(searchOpen && "text-fg")}
            icon={<MagnifyingGlass size={20} weight={searchOpen ? "bold" : "regular"} aria-hidden="true" />}
          />
        );
      case "core:appearance":
        return (
          <IconButton
            key={id}
            size="toolbar"
            label={t("readingAppearance")}
            aria-expanded={appearanceOpen}
            aria-controls={drawerId}
            onClick={() => setAppearanceOpen(!appearanceOpen)}
            className={cn(appearanceOpen && "text-fg")}
            icon={<TextAa size={20} weight={appearanceOpen ? "bold" : "regular"} aria-hidden="true" />}
          />
        );
      case "core:chat":
        return (
          <IconButton
            key={id}
            size="toolbar"
            label={t("chat")}
            aria-pressed={chatShown}
            onClick={toggleNotes}
            className={cn(chatShown && "text-fg")}
            icon={<ChatCircle size={20} weight={chatShown ? "bold" : "regular"} aria-hidden="true" />}
          />
        );
      default:
        return null;
    }
  };
  const toolbarSlots = isPhone ? toolbarInline.map(toolbarNode).filter((node) => node !== null) : [];
  // Phones open appearance and notes in the bottom bar's drawer, whether
  // their icon is in the toolbar or in "More". The desktop header needs a
  // dialog for appearance once it is arranged into the overflow menu.
  const appearanceDialog = !isPhone && !readerLayout.visible.includes("core:appearance");
  const closePhoneSheet = () => {
    if (searchOpen) setSearchOpen(false);
    else if (sideOpen) closeSide();
    else if (pluginPanel) closePluginPanel();
    else setAppearanceOpen(false);
  };
  const renderPhoneSheet = (key: NonNullable<typeof phoneSheet>): SheetContent =>
    key === "search"
      ? {
          title: t("contentsSearchLabel"),
          height: "full",
          body: searchPanel({ showCancel: true, focusRestored: false }),
        }
      : key === "appearance"
        ? {
            title: t("readingAppearance"),
            body: (
              <div className="min-h-0 overflow-y-auto px-8 pb-5 pt-1">
                <ReaderAppearancePanel bookId={bookId} fixedLayout={fixedLayout} />
              </div>
            ),
          }
        : key === "plugin"
          ? { title: pluginPanelTitle, height: "full", body: pluginPanelBody }
          : { title: key === "notes" ? t("notes") : t("tableOfContents"), height: "full", body: sidePanel(key) };
  const drawer: ReaderDrawer | null = isPhone && !toolbarOnTop && appearanceOpen ? "appearance" : null;
  const closeDrawer = () => setAppearanceOpen(false);
  const renderDrawer = (): ReaderBottomBarDrawer => ({
    title: t("readingAppearance"),
    body: (
      <div className="min-h-0 overflow-y-auto px-8 pb-5 pt-1">
        <ReaderAppearancePanel bookId={bookId} fixedLayout={fixedLayout} />
      </div>
    ),
  });

  const rightDockShown = chatShown || (!isPhone && pluginShown);
  // The phone's chat page leaves the way it came, pulled down by its top bar
  // (its transcript scrolls by the same movement), or by the iOS back swipe.
  const tocSheetRef = useRef<HTMLElement | null>(null);
  const chatRef = useRef<HTMLElement | null>(null);
  const chatBarRef = useRef<HTMLDivElement | null>(null);
  usePanelSwipeDismiss(chatRef, {
    open: notesOpen,
    enabled: chatPageShown,
    exit: "down",
    handleRef: chatBarRef,
    onDismiss: () => setNotesOpen(false),
  });
  // A full-screen sheet would hide the jump it just made.
  const closeTocSheetOnPhone = () => {
    if (isPhone) closeSide();
  };
  // A thread opens in the panel, with its passage on the page beside it. A
  // phone's sheet covers the page, which stays where it is until the reader
  // goes to the passage from the thread; a chapter's thread moves nothing.
  const openQuestionThread = (thread: QuestionThread, markId: string | null = null) => {
    setOpenedThread({ id: thread.id, markId });
    if (thread.cfiRange && !isPhone) onAnnotationSelect?.(thread.cfiRange, { keepControls: true });
  };

  return (
    // overflow-clip (not -hidden): clips the off-screen panels the same way, but
    // is NOT a scroll container — so focusing/scrolling a panel that's still
    // sliding in can't scroll this box sideways and drift the whole overlay.
    <div className={cn("pointer-events-none fixed inset-0 z-50 flex min-h-0 flex-col overflow-clip")}>
      {searchDialog && (
        <Dialog
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          aria-label={t("contentsSearchLabel")}
          className="overflow-hidden p-0"
        >
          {searchPanel({ showCancel: true, className: "h-[min(32rem,70dvh)]" })}
        </Dialog>
      )}
      {pageContentAction && (
        <Dialog open onClose={() => setPageContentDialog(null)} aria-label={contributionText(pageContentAction.title)}>
          <PageContentPanel action={pageContentAction} book={bookInput} onClose={() => setPageContentDialog(null)} />
        </Dialog>
      )}
      {appearanceDialog && (
        <Dialog
          open={appearanceOpen}
          onClose={() => setAppearanceOpen(false)}
          title={t("readingAppearance")}
          className="max-h-full overflow-y-auto"
        >
          <ReaderAppearancePanel bookId={bookId} fixedLayout={fixedLayout} />
        </Dialog>
      )}
      {/* Top bar — doubles as the window drag region on desktop. Non-interactive
          children stay pointer-events-none so a drag started anywhere but the
          buttons falls through to this element; the buttons re-enable clicks.
          Left padding clears the macOS traffic lights when present. */}
      <div
        data-tauri-drag-region="deep"
        inert={!topBarShown || chatPageShown}
        style={{
          // Left clears the macOS traffic lights (zero on Windows/Linux, where
          // the frameless reader keeps no window controls at all — immersive
          // reading stays chrome-free); the right uses the plain edge inset so
          // the appearance/notes cluster sits flush against the right edge
          // instead of being pushed inward by a mirrored offset. On mobile
          // both sides also clear the display-cutout safe areas, and the bar
          // grows downward past the status bar (content stays a 3rem band).
          paddingLeft: "max(1.25rem, var(--ra-traffic-light-inset), var(--ra-safe-left))",
          paddingRight: "max(1.25rem, var(--ra-safe-right))",
          paddingTop: "var(--ra-safe-top)",
          // A phone's actions at the top add their own row under the 3rem band.
          height: toolbarOnTop ? "calc(var(--ra-reader-bar-height) + 2.75rem)" : "var(--ra-reader-bar-height)",
        }}
        className={cn(
          // Fixed 3rem content band, matching the main AppHeader. Both bars then
          // center their controls on the same 24px axis, so the single native
          // traffic-light inset (tuned for that band) aligns with both. A taller
          // bar would drop the controls below the lights.
          //
          // z-20 (relative + z-index makes a stacking context) keeps the bar
          // above the docked panels (z-10), so the appearance/stats popovers and
          // button tooltips nested inside it aren't painted under the DOM-later
          // contents/chat panels. Lifting the whole band lifts them too.
          //
          // Hidden, it is also `invisible` (transition-all flips visibility at
          // the end of the fade): its buttons opt back into pointer events, and
          // where `inert` and the standalone `translate` property are missing
          // (Chrome < 102 / < 104) a merely transparent bar would still catch
          // clicks meant for the page or a dock's top band beneath it.
          "pointer-events-auto relative z-20 shrink-0 bg-fill transition-all duration-250 ease-out",
          topBarShown
            ? "visible translate-y-0 opacity-100"
            : "invisible -translate-y-full opacity-0 pointer-events-none",
        )}
      >
        {/* On phones the progress scrubber takes hold of the whole header
            behind this row; lifting the row keeps its buttons' taps. */}
        <div
          className={cn(
            "pointer-events-none flex items-center gap-3",
            toolbarOnTop ? "h-12" : "h-full",
            isPhone && "relative z-[1]",
          )}
        >
          {/* Phones keep back to the left of the title and "More" to its
              right; everything else lives in the bottom toolbar. Equal-width
              sides keep the title centered even when "More" has nothing. */}
          {isPhone && (
            <div className="flex w-9 shrink-0 items-center">
              <IconButton
                label={t("backToShelf")}
                onClick={onBack}
                className="pointer-events-auto"
                icon={<CaretLeft size={20} weight="regular" aria-hidden="true" />}
              />
            </div>
          )}

          {/* Left cluster: back to shelf + contents toggle. */}
          {!isPhone && (
            <div className="ml-2 flex shrink-0 items-center gap-0.5">
              <Tooltip content={t("shelf")} side="bottom" className="pointer-events-auto">
                <IconButton
                  size="sm"
                  label={t("backToShelf")}
                  onClick={onBack}
                  icon={<CaretLeft size={18} weight="regular" aria-hidden="true" />}
                />
              </Tooltip>
              <Tooltip content={t("contents")} side="bottom" className="pointer-events-auto">
                <IconButton
                  size="sm"
                  label={t("tableOfContents")}
                  aria-pressed={sideShown("contents")}
                  onClick={toggleToc}
                  className={cn(sideShown("contents") && "text-fg")}
                  icon={
                    <ListBullets size={18} weight={sideShown("contents") ? "bold" : "regular"} aria-hidden="true" />
                  }
                />
              </Tooltip>
              <Tooltip content={t("notes")} side="bottom" className="pointer-events-auto">
                <IconButton
                  size="sm"
                  label={t("notes")}
                  aria-pressed={sideShown("notes")}
                  onClick={toggleNotesView}
                  className={cn(sideShown("notes") && "text-fg")}
                  icon={<Notebook size={18} weight={sideShown("notes") ? "bold" : "regular"} aria-hidden="true" />}
                />
              </Tooltip>
            </div>
          )}

          {/* Center: title (prominent) with a small progress readout beneath. */}
          {title && (
            <div className="min-w-0 flex-1 px-2 text-center">
              <Body className="truncate text-sm font-semibold leading-tight text-fg">{title}</Body>
              {/* Arbitrary px size: tailwind-merge would strip a custom
                  `text-*` size token when a `text-*` color is also present. */}
              {/* Phones name the chapter there too; the percentage keeps
                  its place when a long chapter name truncates. */}
              {isPhone && currentChapterLabel ? (
                <span className="flex justify-center gap-1 font-sans text-eyebrow leading-tight text-fg-subtle">
                  <span className="min-w-0 truncate">{currentChapterLabel}</span>
                  {percent != null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0 tabular-nums">{formatPercent(percent)}</span>
                    </>
                  )}
                </span>
              ) : (
                progressLabel && (
                  <span className="block truncate font-sans text-eyebrow leading-tight tabular-nums text-fg-subtle">
                    {progressLabel}
                  </span>
                )
              )}
            </div>
          )}

          {/* Right cluster: user-arranged (navigator/appearance/chat + plugin
              items), remainder behind the vertical-dots overflow. */}
          {isPhone && (
            <div className="flex w-9 shrink-0 items-center justify-end">
              <MenuOverflow entries={toolbarOverflowEntries} className="pointer-events-auto" />
            </div>
          )}
          {!isPhone && (
            <div className="flex shrink-0 items-center justify-end gap-0.5">
              {readerLayout.visible.map((id) => {
                if (id.startsWith("plugin:")) {
                  const action = readerPluginActions.find((entry) => pluginMenuId(entry.key) === id);
                  if (action?.pageContent) return <PageContentHeaderItem key={id} action={action} book={bookInput} />;
                  return action ? (
                    <PluginHeaderItem
                      key={id}
                      action={action}
                      input={{ book: bookInput }}
                      panel={panelOf(action)}
                      buttonClassName="pointer-events-auto"
                    />
                  ) : null;
                }
                const node = coreReaderNodes[id];
                return node ? (
                  <span key={id} className="contents">
                    {node}
                  </span>
                ) : null;
              })}
              {/* Not one of the arranged items: the bar's own setting, like
                  the overflow menu beside it. */}
              <Tooltip
                content={headerPinned ? t("unpinHeader") : t("pinHeader")}
                side="bottom"
                className="pointer-events-auto"
              >
                <IconButton
                  size="sm"
                  label={headerPinned ? t("unpinHeader") : t("pinHeader")}
                  aria-pressed={headerPinned}
                  onClick={() => togglePin("header")}
                  className={cn(headerPinned && "text-fg")}
                  icon={<PushPin size={18} weight={headerPinned ? "fill" : "regular"} aria-hidden="true" />}
                />
              </Tooltip>
              <MenuOverflow entries={readerOverflowEntries} className="pointer-events-auto" />
            </div>
          )}
        </div>

        {/* The phone's actions, every control at the top: the bottom bar's
            slots, measured the same way, in a row under the title band. */}
        {toolbarOnTop && (
          <div
            ref={toolbarRowRef}
            className="relative z-[1] -mx-3 grid"
            style={{ gridTemplateColumns: `repeat(${Math.max(1, toolbarSlots.length)}, minmax(0, 1fr))` }}
          >
            {toolbarSlots}
          </div>
        )}

        {/* Reading progress, merged into the header's bottom edge — and the
            scrubber: hover it for a readout, drag it to jump. On phones a
            sideways drag anywhere across the header scrubs. */}
        <ReaderProgressScrubber
          fraction={progress ?? null}
          currentPage={currentPage}
          totalPages={totalPages}
          pageAt={pageAt}
          marks={progressMarks}
          onSeek={onSeek}
          hitArea={isPhone ? "header" : "edge"}
        />
      </div>

      {/* Middle zone -- panels dock to the edges while the reader shows through.
          The panels stay mounted; whether each is revealed comes from
          useReaderPanels. A dock floats over the page and shows with the
          chrome unless its side is pinned; a pinned dock the page makes room
          for stays beside it while the chrome comes and goes (one the window
          is too narrow for floats). Docks keep their open state, so dismissing
          then re-opening the header restores whatever was showing (and avoids
          a re-fetch flash); phone sheets are closed by the hook when the
          chrome hides. Off a phone the zone runs up under the top bar, so a
          dock fills the window's height: the dock's band (title, pin and
          close) sits just below the bar, and takes the bar's place at the
          window's edge when a pinned dock stays without it. On a phone the zone is no layer of its own, so
          that the chat page in it can lie over both bars. */}
      <div
        className={cn(
          "pointer-events-none relative flex min-h-0 flex-1 items-stretch justify-between",
          !isPhone && "z-10",
        )}
        style={isPhone ? undefined : { marginTop: "calc(-1 * var(--ra-reader-bar-height))" }}
      >
        {/* While the bottom bar's drawer is open, a tap on the page closes
            the drawer rather than reaching the book (and toggling the chrome). */}
        {drawer && (
          <div aria-hidden="true" className="pointer-events-auto absolute inset-0 z-[1]" onClick={closeDrawer} />
        )}
        {/* The way back after a jump, and another device's newer place, float
            over the bottom of the page whether or not the chrome shows; they
            come first so floating docks and the phone's sheets cover them,
            and they centre on the page between docks that make room. They
            clear the footer strip, and the unit navigator's bar where that
            mode puts one. A phone's bottom bar already keeps this zone above
            the strip and the safe area. The synced place arrives on its own,
            so its slot is a live region that announces it. */}
        <div
          className="absolute flex flex-col items-center gap-2 px-4"
          style={{
            left: docks.left,
            right: docks.right,
            bottom: textUnitModeActive
              ? "5rem"
              : isPhone && !toolbarOnTop
                ? "0.75rem"
                : "calc(2.25rem + var(--ra-safe-bottom))",
          }}
        >
          <div aria-live="polite" className="flex max-w-full flex-col items-center gap-2">
            {bookRemoval && (
              <ReaderBookRemoved
                removedElsewhere={bookRemoval.removedElsewhere}
                keeping={bookRemoval.keeping}
                failure={bookRemoval.failure}
                onKeep={bookRemoval.onKeep}
              />
            )}
            {syncedPosition && (
              <ReaderSyncedPosition
                place={syncedPosition.place}
                onGo={syncedPosition.onGo}
                onDismiss={syncedPosition.onDismiss}
              />
            )}
          </div>
          {jumpReturn.origin && (
            <ReaderJumpReturn
              page={jumpReturn.origin.page}
              shown={jumpReturn.shown}
              onHold={jumpReturn.hold}
              onBack={jumpReturn.goBack}
              onDismiss={jumpReturn.dismiss}
            />
          )}
        </div>
        {/* Side panel (left): the contents or the notes. A phone shows them in
            a tall sheet instead (Sheet below). */}
        {!isPhone && (
          <section
            ref={tocSheetRef}
            aria-label={sideView === "notes" ? t("notes") : t("tableOfContents")}
            inert={!(leftShown && sideOpen)}
            className={cn(
              // `invisible` once closed (visibility flips at the end of the
              // fade): a hidden dock leaves the tab order and the accessibility
              // tree even where `inert` and the standalone `translate` property
              // behind `translate-x-*` are missing (Chrome < 102 / < 104).
              "flex min-h-0 flex-col transition-[translate,opacity,visibility] duration-200 ease-out",
              "relative h-full shrink-0 border-r border-border-strong/70",
              leftShown && sideOpen
                ? "pointer-events-auto visible translate-x-0 opacity-100"
                : "invisible -translate-x-full opacity-0 pointer-events-none",
            )}
            style={{
              width: sizes.toc,
              backgroundColor: "var(--ra-main-surface-color)",
              paddingLeft: "var(--ra-safe-left)",
            }}
          >
            <DockBand
              title={sideView === "notes" ? t("notes") : t("contents")}
              closeLabel={sideView === "notes" ? t("closeNotesPanel") : t("closeContents")}
              onClose={closeSide}
              underBar={topBarShown || !leftShown}
              pinned={pins.left}
              onTogglePin={() => togglePin("left")}
            />
            <div className="min-h-0 flex-1">{sidePanel(sideView)}</div>
            <ReaderResizeHandle
              edge="right"
              ariaLabel={t("resizeContents")}
              onResize={(delta) => adjustPanel("toc", delta)}
              onCommit={persistPanelSizes}
            />
          </section>
        )}

        {/* AI conversation: docked at the right, or a phone's page. A plugin's
            panel takes its place in the dock, over the chat, which stays as it is. */}
        <section
          ref={chatRef}
          aria-label={!isPhone && pluginInPlace ? pluginPanelTitle : t("chat")}
          // Hidden via transforms (still in the DOM), so without `inert` a focused
          // composer would keep receiving keystrokes off-screen; `inert` also
          // blurs it and drops the panel out of the tab order while closed.
          inert={!rightDockShown}
          className={cn(
            "flex min-h-0 flex-col transition-[translate,opacity,visibility] ease-out",
            isPhone
              ? // Rises with the pace of the other phone sheets. Its edge shows
                // only as it moves: at rest the line lies outside the window.
                "fixed inset-0 z-30 shadow-[0_-1px_0_var(--color-border-strong)] duration-250 motion-reduce:transition-none"
              : "relative h-full shrink-0 border-l border-border-strong/70 duration-200",
            rightDockShown
              ? "pointer-events-auto visible translate-0 opacity-100"
              : cn("invisible pointer-events-none", isPhone ? "translate-y-full" : "translate-x-full opacity-0"),
          )}
          style={{
            width: isPhone ? undefined : sizes.chat,
            backgroundColor: "var(--ra-main-surface-color)",
            paddingRight: "var(--ra-safe-right)",
            paddingLeft: isPhone ? "var(--ra-safe-left)" : undefined,
          }}
        >
          {isPhone ? (
            <ChatPageBar ref={chatBarRef} bookTitle={title} onBack={() => setNotesOpen(false)} />
          ) : (
            <>
              <ReaderResizeHandle
                edge="left"
                ariaLabel={pluginInPlace ? t("resizePanel") : t("resizeChat")}
                onResize={(delta) => adjustPanel("chat", -delta)}
                onCommit={persistPanelSizes}
              />
              <DockBand
                title={pluginInPlace ? pluginPanelTitle : t("chat")}
                closeLabel={pluginInPlace ? t("closePanel") : t("closeChat")}
                onClose={pluginInPlace ? closePluginPanel : () => setNotesOpen(false)}
                underBar={topBarShown || !rightShown}
                pinned={pins.right}
                onTogglePin={() => togglePin("right")}
              />
            </>
          )}
          <div className="relative min-h-0 flex-1">
            <div inert={!chatShown} className={cn("h-full", !isPhone && pluginInPlace && "invisible")}>
              <ChatPanel focusRequestId={chatFocusRequestId} focusOrigin={chatFocusOrigin} revealed={chatShown} />
            </div>
            {!isPhone && pluginPanelBody && (
              <div className="absolute inset-0 flex min-h-0 flex-col">{pluginPanelBody}</div>
            )}
          </div>
        </section>
      </div>

      {isPhone && !toolbarOnTop && (
        <ReaderBottomBar
          visible={barsVisible}
          covered={chatPageShown}
          drawerId={drawerId}
          drawer={drawer}
          renderDrawer={renderDrawer}
          onCloseDrawer={closeDrawer}
          slotRowRef={toolbarRowRef}
          slots={toolbarSlots}
        />
      )}
      {isPhone && <Sheet active={phoneSheet} render={renderPhoneSheet} onClose={closePhoneSheet} />}
    </div>
  );
}

/** The top of a phone's chat page: the way back down to the book, where the
 * reader's own bar has the way back to the shelf, and which book the chat is
 * about. The page is pulled down by it. */
function ChatPageBar({ ref, bookTitle, onBack }: { ref: Ref<HTMLDivElement>; bookTitle: string; onBack: () => void }) {
  const { t } = useTranslation("reader");
  return (
    <div
      ref={ref}
      className="flex shrink-0 touch-none items-center gap-3 border-b border-border/70 bg-fill px-5"
      style={{ height: "var(--ra-reader-bar-height)", paddingTop: "var(--ra-safe-top)" }}
    >
      <div className="flex w-9 shrink-0 items-center">
        <IconButton
          label={t("backToBook")}
          onClick={onBack}
          icon={<CaretDown size={20} weight="regular" aria-hidden="true" />}
        />
      </div>
      <div className="min-w-0 flex-1 px-2 text-center">
        <Body className="truncate text-sm font-semibold leading-tight text-fg">{t("chat")}</Body>
        <span className="block truncate font-sans text-eyebrow leading-tight text-fg-subtle">{bookTitle}</span>
      </div>
      {/* As wide as the way back, so that the title stays centered. */}
      <div aria-hidden="true" className="w-9 shrink-0" />
    </div>
  );
}

/** A dock's top: the room the top bar covers while it shows, then the band
 * naming the dock, with its pin and close buttons. A floating dock shows only
 * with the chrome; a pinned one stays without it, and gives up the bar's room
 * (`useDockTop`). The pin keeps the dock beside the page; the button shows the
 * choice even where the window is too narrow and the pinned dock floats. */
function DockBand({
  title,
  closeLabel,
  onClose,
  underBar,
  pinned,
  onTogglePin,
}: {
  title: string;
  closeLabel: string;
  onClose: () => void;
  /** The top bar is over the dock, or leaving together with it. */
  underBar: boolean;
  pinned: boolean;
  onTogglePin: () => void;
}) {
  const { t } = useTranslation("reader");
  const pinLabel = pinned ? t("unpinPanel") : t("pinPanel");
  const roomRef = useRef<HTMLDivElement | null>(null);
  const bandRef = useRef<HTMLDivElement | null>(null);
  useDockTop(roomRef, bandRef, underBar);
  return (
    <>
      <div ref={roomRef} aria-hidden="true" className="shrink-0" />
      {/* On the dock's own surface, above the list it passes over as it moves. */}
      <div
        ref={bandRef}
        className="relative z-[1] flex h-9 shrink-0 items-center justify-between gap-2 pl-4 pr-2"
        style={{ backgroundColor: "var(--ra-main-surface-color)" }}
      >
        <span className="min-w-0 truncate text-caption text-fg-muted">{title}</span>
        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip content={pinLabel} side="bottom">
            <IconButton
              size="sm"
              label={pinLabel}
              aria-pressed={pinned}
              onClick={onTogglePin}
              className={cn(pinned && "text-fg")}
              icon={<PushPin size={16} weight={pinned ? "fill" : "regular"} aria-hidden="true" />}
            />
          </Tooltip>
          <IconButton size="sm" label={closeLabel} onClick={onClose} icon={<X size={16} aria-hidden="true" />} />
        </div>
      </div>
    </>
  );
}
