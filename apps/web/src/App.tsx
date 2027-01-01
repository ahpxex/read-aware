import { Activity, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { Spinner } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { scheduleIdleWarmup } from "./app-warmup";
import { agentWorkspace, annotationsWorkspace, readerWorkspace, settingsDialog, statsWorkspace } from "./app-surfaces";
import { dismissBootSplash } from "./boot-splash";
import { createLogger } from "./platform/logger";
import { purchaseChannel } from "./platform/purchase-channel";
import { startAppStoreDelivery } from "./platform/sync/app-store-delivery";
import { AIConsentDialog } from "./features/ai/components/AIConsentDialog";
import { MarkdownLinkDialog } from "./features/ai/components/MarkdownLinkDialog";
import { DropImportOverlay } from "./features/library/components/DropImportOverlay";
import { LibraryWorkspace } from "./features/library/components/LibraryWorkspace";
import { useBookPickerWarmup } from "./features/library/hooks/useBookPickerWarmup";
import { useDropBookImport } from "./features/library/hooks/useDropBookImport";
import { useExternalBookOpens } from "./features/library/hooks/useExternalBookOpens";
import { useLibraryController } from "./features/library/hooks/useLibraryController";
import { useStartupBook } from "./features/library/hooks/useStartupBook";
import { BOOK_FILE_ACCEPT } from "./features/library/lib/pick-book-files";
import type { LibraryBook } from "./features/library/lib/library-types";
import { AppHeader } from "./features/navigation/components/AppHeader";
import { BottomNavigation } from "./features/navigation/components/BottomNavigation";
import { PagePane } from "./features/navigation/components/PagePane";
import { usePageSwipe } from "./features/navigation/hooks/usePageSwipe";
import { usePrimaryDestinations } from "./features/navigation/hooks/usePrimaryDestinations";
import { useScreenKeyboard } from "./features/navigation/hooks/useScreenKeyboard";
import { usePrimaryNavPlacement, usePrimaryNavPlacementOffered } from "./features/menus";
import { useAgentHeaderActions } from "./features/agent/hooks/useAgentHeaderActions";
import { threadsPaletteOpenAtom } from "./features/agent/state/threads-palette";
import { useAnnotationsHeaderSearch } from "./features/annotations/hooks/useAnnotationsHeaderSearch";
import { useAnnotationsMoreCommands } from "./features/annotations/hooks/useAnnotationsMoreCommands";
import { usePluginAgentHeaderEntries } from "./features/plugins/hooks/usePluginAgentHeaderEntries";
import { SyncIndicator } from "./features/sync";
import { UpdateIndicator, useSoftwareUpdate, WhatsNewDialog } from "./features/update";
import { ShelfViewMenu } from "./features/shelf/components/ShelfViewMenu";
import { TagManagerDialog } from "./features/shelf/components/TagManagerDialog";
import { useShelfMoreCommands } from "./features/shelf/hooks/useShelfMoreCommands";
import { useOpenBookRequestHandler } from "./features/ai/hooks/useOpenBookRequest";
import { AlarmRinger, useReminderShell } from "./features/reminders";
import { newGlobalThreadId } from "./features/ai/lib/conversation-store";
import { activeGlobalThreadAtom } from "./features/ai/state/global-thread";
import { useReaderSession } from "./features/reader/hooks/useReaderSession";
import { useReaderStandby } from "./features/reader/hooks/useReaderStandby";
import { useGlobalShortcuts } from "./features/settings/hooks/useGlobalShortcuts";
import { AppStorePlansDialog } from "./features/settings/components/AppStorePlansDialog";
import { useBillingReturnDeepLink } from "./features/settings/hooks/useBillingReturnDeepLink";
import { useSyncLoginDeepLink } from "./features/settings/hooks/useSyncLoginDeepLink";
import { usePluginCommandShortcuts } from "./features/plugins/hooks/usePluginCommandShortcuts";
import { useSurfaceHandoff } from "./hooks/useSurfaceHandoff";
import { startSyncScheduler } from "./platform/sync/sync-scheduler";
import { watchExternalStoreChanges } from "./platform/external-store-changes";
import { startMetadataProviders } from "./features/plugins/lib/metadata-lookup";
import { sendAppToBackground } from "./platform/back-navigation";
import { useBackNavigation } from "./hooks/useBackNavigation";
import { CommandPalette } from "./features/command/components/CommandPalette";
import { FeatureErrorBoundary } from "./components/FeatureErrorBoundary";
import type { CommandContext } from "./features/command/lib/build-commands";
import { useDestinationCommands } from "./features/command/hooks/useDestinationCommands";
import { PluginDialogHost } from "./features/plugins/components/PluginDialogHost";
import { PluginUriPrompt } from "./features/plugins/components/PluginUriPrompt";
import { PluginDeletionDialog } from "./features/plugins/components/PluginDeletionDialog";
import { PluginInstallConsentDialog } from "./features/plugins/components/PluginInstallConsentDialog";
import { NamedPluginBlock } from "./features/plugins/components/NamedPluginBlock";
import { AppPartsContext, type AppParts } from "./features/plugins/lib/app-parts";
import { PluginPageHost } from "./features/plugins/components/PluginPageHost";
import { PluginToastBridge } from "./features/plugins/components/PluginToastBridge";
import { usePluginCommandItems } from "./features/plugins/hooks/usePluginCommandItems";
import { initializePlugins } from "./features/plugins/runtime/plugin-host";
import { initializeUserFonts } from "./features/settings/lib/user-fonts";
import { pluginsReadyAtom } from "@/features/plugins/runtime";
import { updatePluginsFromMarketplace } from "./features/plugins/runtime/plugin-updates";
import { useReadingRuntimeShell } from "./features/reader/hooks/useReadingRuntimeShell";
import { useWorkspaceShell } from "./hooks/useWorkspaceShell";
import { WorkspaceCommit } from "./components/WorkspaceCommit";

// The shelf is the boot-critical surface; everything below is split out of its
// chunk and prefetched on idle (see app-warmup.ts and app-surfaces.tsx), so
// cold start parses less JS but the panels still open instantly.
const ReaderWorkspace = readerWorkspace.Surface;
const AgentWorkspace = agentWorkspace.Surface;
const StatsWorkspace = statsWorkspace.Surface;
const AnnotationsWorkspace = annotationsWorkspace.Surface;
const SettingsDialog = settingsDialog.Surface;

/** 懒面冷加载时的占位：安静的居中 spinner，而不是一片空白。 */
function SurfaceFallback() {
  return (
    <div className="flex h-full min-h-[50vh] items-center justify-center">
      <Spinner size="sm" />
    </div>
  );
}
import {
  commandSearchOpenAtom,
  activeTopNavAtom,
  generalSettingsAtom,
  settingsOpenAtom,
  shelfViewAtom,
  type TopNav,
} from "./state/ui";
import { shelfPagesAtom, shelfScope } from "./features/shelf";
import { shelfParts } from "./features/library/shelf-parts";
import { ShelfSourceContext, type ShelfSource } from "./features/library/state/shelf-source";

/** What plugins' views can hold by name, from the features it belongs to. */
const appParts: AppParts = { ...shelfParts, PluginBlock: NamedPluginBlock };

function App() {
  const [searchModalOpen, setSearchModalOpen] = useAtom(commandSearchOpenAtom);
  const [settingsOpen, setSettingsOpen] = useAtom(settingsOpenAtom);
  const generalSettings = useAtomValue(generalSettingsAtom);
  const pluginsReady = useAtomValue(pluginsReadyAtom);
  const pageAreaRef = useRef<HTMLDivElement>(null);
  const { loadCurrentVersion, checkForUpdates } = useSoftwareUpdate();
  // Latch: mount the (lazy) settings dialog on first open and keep it mounted,
  // preserving the always-mounted dialog's state/exit-animation behavior while
  // keeping its chunk out of the boot path.
  const [settingsMounted, setSettingsMounted] = useState(false);
  useEffect(() => {
    if (settingsOpen) setSettingsMounted(true);
  }, [settingsOpen]);

  useEffect(() => {
    dismissBootSplash();
    scheduleIdleWarmup();
    const pluginsInitialized = initializePlugins();
    // Imported-font registry: populate + keep it observing its events.
    initializeUserFonts();
    // No-ops until an account is connected (Settings → Account); off the boot path.
    const stopSync = startSyncScheduler();
    // iPhone and iPad: what the App Store charged for becomes the account's plan.
    const stopAppStoreDelivery = startAppStoreDelivery();
    // The `ra` CLI may write this library while the app runs.
    const stopExternalChanges = watchExternalStoreChanges();
    // Plugin metadata providers: offered to the agent, and run on new imports when automatic.
    const stopMetadataLookups = startMetadataProviders();
    // Off the boot path: plugin updates read the installed list, so they wait
    // for initialization as well as the delay.
    const updateCheck = window.setTimeout(
      () =>
        void pluginsInitialized
          .then(updatePluginsFromMarketplace)
          .catch((error) => createLogger("plugins").error("Plugin update check failed", error)),
      10_000,
    );
    // Keep the agent package out of the boot chunk; maintenance itself waits for
    // an idle slot and no-ops until AI is configured.
    let disposed = false;
    let stopAgentMaintenance: (() => void) | undefined;
    let stopModelCatalog: (() => void) | undefined;
    void import("./features/ai/lib/model-catalog")
      .then(({ startModelCatalogRefresh }) => {
        if (!disposed) stopModelCatalog = startModelCatalogRefresh();
      })
      .catch((error) => {
        createLogger("model-catalog").error("Initialization failed", error);
      });
    const maintenanceStart = window.setTimeout(() => {
      void import("./features/ai/agent/maintenance").then(({ startAgentMaintenance }) => {
        if (disposed) return;
        stopAgentMaintenance = startAgentMaintenance();
      });
    }, 15_000);
    return () => {
      disposed = true;
      window.clearTimeout(updateCheck);
      window.clearTimeout(maintenanceStart);
      stopAgentMaintenance?.();
      stopModelCatalog?.();
      stopSync();
      stopAppStoreDelivery();
      stopExternalChanges();
      stopMetadataLookups();
    };
  }, []);

  usePluginCommandShortcuts();
  // Sign-in links (readaware://sync/login/…) land in Settings → Account.
  useSyncLoginDeepLink();
  // Post-checkout returns (readaware://billing/success) land there too — a
  // fresh account fetch shows the new plan, no sign-in step.
  useBillingReturnDeepLink();

  const [activeTopNav, setActiveTopNav] = useAtom(activeTopNavAtom);
  const setActiveGlobalThreadId = useSetAtom(activeGlobalThreadAtom);
  const setThreadsPaletteOpen = useSetAtom(threadsPaletteOpenAtom);
  // The page that shows the shelf's books: the library's, or a plugin's made of its parts.
  const showsBooks = useAtomValue(shelfPagesAtom).has(activeTopNav);
  const shelfPage = showsBooks ? activeTopNav : "shelf";
  const scope = shelfScope(shelfPage);
  const [activeCollectionId, setActiveCollectionId] = useAtom(scope.collection);
  const shelfView = useAtomValue(shelfViewAtom);
  const shelfSelecting = useAtomValue(scope.selection).active;
  const setShelfSelection = useSetAtom(scope.selection);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const openTagManager = useCallback(() => setTagManagerOpen(true), []);
  const shelfCommands = useShelfMoreCommands(shelfPage, openTagManager);
  const annotationsCommands = useAnnotationsMoreCommands();
  const annotationsSearch = useAnnotationsHeaderSearch();
  const library = useLibraryController();
  const reader = useReaderSession({
    applyOptimisticProgress: library.applyOptimisticProgress,
    replaceBookInState: library.replaceBookInState,
    reportError: library.reportError,
  });
  const { openReader } = reader;

  // Shelf ⇄ reader surface handoff: opaque-incoming / fading-outgoing, with
  // the open-direction fade deferred until the reader has rendered and the
  // main thread can animate again. See useSurfaceHandoff for the rules.
  const { shelfHandoff, readerExiting, openBook, closeBook } = useSurfaceHandoff(reader);

  const createGlobalConversation = useCallback(() => {
    setActiveGlobalThreadId(newGlobalThreadId());
    setActiveTopNav("agent");
    if (reader.selectedBook) void closeBook();
  }, [closeBook, reader.selectedBook, setActiveGlobalThreadId, setActiveTopNav]);

  const primaryDestinations = usePrimaryDestinations();
  // A phone's navigation at the bottom gives its place to the bar of what is
  // selected on the shelf, and to the keyboard.
  const navigationPlacement = usePrimaryNavPlacement();
  // The search a phone's header opens for the page in place of the app's.
  const pageSearch = activeTopNav === "annotations" && navigationPlacement === "bottom" ? annotationsSearch : undefined;
  const keyboardOpen = useScreenKeyboard();
  const bottomNavShown = !(showsBooks && shelfSelecting);
  const bottomNavStands =
    navigationPlacement === "bottom" && primaryDestinations.length > 0 && bottomNavShown && !keyboardOpen;
  const selectPrimaryDestination = useCallback(
    (index: number) => {
      // The reader owns the screen; surface switching underneath it would be
      // invisible. Close the book first (back / navigation), then switch.
      if (reader.selectedBook) return false;
      const destination = primaryDestinations[index];
      if (!destination) return false;
      setActiveTopNav(destination.topNav);
      return true;
    },
    [reader.selectedBook, primaryDestinations, setActiveTopNav],
  );

  useGlobalShortcuts({
    // On the Agent page the search key looks through its threads; elsewhere
    // it opens the command center.
    onOpenSearch: () => {
      if (activeTopNav === "agent" && !reader.selectedBook) setThreadsPaletteOpen(true);
      else setSearchModalOpen(true);
    },
    onOpenSettings: () => setSettingsOpen(true),
    onNewConversation: createGlobalConversation,
    onSelectPrimaryDestination: selectPrimaryDestination,
  });

  useEffect(() => {
    void loadCurrentVersion();
  }, [loadCurrentVersion]);

  useEffect(() => {
    if (generalSettings.autoUpdate) void checkForUpdates();
  }, [generalSettings.autoUpdate, checkForUpdates]);

  // While the shelf holds over the opening reader it must stay VISUALLY
  // frozen: opening bumps lastOpenedAt, and the recency sort would otherwise
  // jump the clicked book to the front mid-handoff. Snapshot the books at
  // click time and render the held shelf from the snapshot; the live order
  // returns once the handoff ends (so closing shows the final order at once).
  const [heldShelfBooks, setHeldShelfBooks] = useState<LibraryBook[] | null>(null);
  const handleOpenBook = useCallback(
    (book: LibraryBook, navigationIntent?: number) => {
      openBook(book, navigationIntent);
      setHeldShelfBooks(library.books);
    },
    [library.books, openBook],
  );
  useReadingRuntimeShell(handleOpenBook, closeBook);
  const workspaceToken = useWorkspaceShell(
    !!reader.selectedBook,
    library.books,
    library.collections,
    library.libraryReady,
  );
  useStartupBook({
    startView: generalSettings.startView,
    ready: library.libraryReady && pluginsReady,
    idle:
      !reader.selectedBook &&
      activeTopNav === "shelf" &&
      !activeCollectionId &&
      !settingsOpen &&
      !searchModalOpen &&
      !shelfSelecting,
    books: library.books,
    openBook: handleOpenBook,
    reportError: library.reportError,
  });
  useEffect(() => {
    if (shelfHandoff === "idle") setHeldShelfBooks(null);
  }, [shelfHandoff]);
  // The reader holds a book nobody is reading: behind the shelf, out of reach.
  const readerStanding = reader.standby && !readerExiting;
  // The shelf is showing, and nothing is being read or changing hands.
  const shelfSettled = library.libraryReady && !reader.selectedBook && shelfHandoff === "idle" && !readerExiting;
  // The book read last is the one most often opened next: keep it ready.
  useReaderStandby({
    enabled: pluginsReady && shelfSettled,
    holding: reader.readerBook?.id ?? null,
    books: library.books,
    standbyBook: reader.standbyBook,
    release: reader.dropStandby,
  });
  useBookPickerWarmup(shelfSettled);

  // On a phone the primary pages lie side by side, and a swipe turns to the next.
  const pageTrackRef = useRef<HTMLDivElement>(null);
  const swipeable = usePrimaryNavPlacementOffered() && !reader.selectedBook && shelfHandoff === "idle";
  const { swipe, slidIn } = usePageSwipe(pageTrackRef, {
    // What is selected on the shelf, or being typed, is left before the page is.
    enabled: swipeable && bottomNavShown && !keyboardOpen,
    pages: primaryDestinations.filter(({ enabled }) => enabled).map(({ topNav }) => topNav),
    current: activeTopNav,
    onNavigate: setActiveTopNav,
  });
  const shownPages = swipe ? [swipe.from, swipe.to] : [activeTopNav];
  const paneProps = { current: activeTopNav, swipe, slidIn, swipeable };

  // The Agent page's header actions: its own (New conversation, and the thread
  // switcher where the page's title does not open it), then the plugins'.
  const agentHeaderActions = [
    ...useAgentHeaderActions({
      onNewConversation: createGlobalConversation,
      threadsInTitle: navigationPlacement === "bottom",
    }),
    ...usePluginAgentHeaderEntries(),
  ];

  // Chat book cards → open the reader (the cards dispatch via an atom).
  useOpenBookRequestHandler({
    books: library.books,
    openBook: handleOpenBook,
    currentBookId: reader.selectedBook?.id ?? null,
    ready: library.libraryReady,
    loadFailure: library.loadFailure,
  });

  // Spinner feedback on the clicked cover while the shelf holds.
  const openingBookId = shelfHandoff !== "idle" ? (reader.selectedBook?.id ?? null) : null;

  // Esc backs out one pushed view at a time — an open collection back to every
  // book of its page, or a standalone surface to the shelf. Skipped while
  // reading (the engine owns Esc), while a dialog is open (it owns its own), and
  // during selection mode (whose own surfaces handle Esc).
  const inSecondary = activeTopNav !== "shelf";
  const inCollection = showsBooks && activeCollectionId !== null;
  useEffect(() => {
    if (reader.selectedBook || (!inSecondary && !inCollection)) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (settingsOpen || searchModalOpen || shelfSelecting) return;
      event.preventDefault();
      if (inCollection) setActiveCollectionId(null);
      else setActiveTopNav("shelf");
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    reader.selectedBook,
    inSecondary,
    inCollection,
    settingsOpen,
    searchModalOpen,
    shelfSelecting,
    setActiveTopNav,
    setActiveCollectionId,
  ]);

  // Android back button/gesture: one layer per press, see useBackNavigation.
  useBackNavigation(
    {
      settingsOpen,
      searchOpen: searchModalOpen,
      shelfSelecting,
      bookOpen: !!reader.selectedBook,
      pageSearching: pageSearch?.open ?? false,
      inSecondary,
      inCollection,
    },
    {
      settings: () => setSettingsOpen(false),
      search: () => setSearchModalOpen(false),
      selection: () => setShelfSelection({ active: false, ids: [] }),
      book: () => void closeBook(),
      pageSearch: () => pageSearch?.onClose(),
      secondary: () => setActiveTopNav("shelf"),
      collection: () => setActiveCollectionId(null),
      background: sendAppToBackground,
    },
  );

  const openAppSurface = useCallback(
    (surface: TopNav) => {
      setActiveTopNav(surface);
      if (reader.selectedBook) void closeBook();
    },
    [closeBook, reader.selectedBook, setActiveTopNav],
  );

  // A tapped notification opens its book, the statistics, or Settings → Reminders.
  useReminderShell({
    ready: library.libraryReady,
    books: library.books,
    openBook: handleOpenBook,
    openSurface: openAppSurface,
  });

  const pluginCommandItems = usePluginCommandItems();
  const destinationCommands = useDestinationCommands(openAppSurface);

  const handleCommandOpenBook = useCallback(
    (book: LibraryBook) => {
      if (reader.selectedBook && !readerExiting && shelfHandoff === "idle") {
        if (reader.selectedBook.id !== book.id) openReader(book);
        return;
      }
      handleOpenBook(book);
    },
    [handleOpenBook, openReader, reader.selectedBook, readerExiting, shelfHandoff],
  );

  // OS-level entry points into the import pipeline: file associations
  // (double-click / "open with" → import, then straight into the reader) and
  // window-wide drag-and-drop (import only; the shelf shows the result).
  useExternalBookOpens({
    enabled: library.libraryReady,
    importSources: library.importSources,
    openBook: handleCommandOpenBook,
    reportError: library.reportError,
  });
  const dropImportActive = useDropBookImport(library.importSources, library.reportError);

  const commandContext: CommandContext = {
    activeTopNav,
    destinations: destinationCommands,
    readingBookId: reader.selectedBook?.id ?? null,
    shelfView,
    collections: library.collections,
    books: library.books,
    importBook: () => {
      openAppSurface("shelf");
      library.openImportPicker();
    },
    importFolder: () => {
      openAppSurface("shelf");
      library.openFolderImportPicker();
    },
  };

  // A page other than the shelf, which is always there. One being swiped in is
  // not the workspace's answer to anything yet.
  const renderPage = (page: Exclude<TopNav, "shelf">) => {
    const commit = page === activeTopNav && <WorkspaceCommit surface={page} token={workspaceToken} />;
    switch (page) {
      case "agent":
        return (
          <FeatureErrorBoundary surface="agent">
            <Suspense fallback={<SurfaceFallback />}>
              <AgentWorkspace />
              {commit}
            </Suspense>
          </FeatureErrorBoundary>
        );
      case "stats":
        return (
          <FeatureErrorBoundary surface="stats">
            <Suspense fallback={<SurfaceFallback />}>
              <StatsWorkspace books={library.books} onOpenBook={handleOpenBook} />
              {commit}
            </Suspense>
          </FeatureErrorBoundary>
        );
      case "annotations":
        return (
          <FeatureErrorBoundary surface="annotations">
            <Suspense fallback={<SurfaceFallback />}>
              <AnnotationsWorkspace books={library.books} />
              {commit}
            </Suspense>
          </FeatureErrorBoundary>
        );
      default:
        return (
          <FeatureErrorBoundary surface="plugin-page">
            <PluginPageHost navKey={page} onExit={() => setActiveTopNav("shelf")} />
          </FeatureErrorBoundary>
        );
    }
  };

  const shelfSource: ShelfSource = useMemo(
    () => ({
      isReady: library.libraryReady,
      loadFailure: library.loadFailure,
      onRetryLoad: library.retryLoad,
      books: heldShelfBooks ?? library.books,
      pendingBooks: heldShelfBooks ? [] : library.pendingBooks,
      collections: library.collections,
      openingBookId,
      importingCount: library.importingCount,
      onImport: library.openImportPicker,
      onOpenBook: handleOpenBook,
      onRemoveBook: library.handleRemoveBook,
      onToggleStar: library.handleToggleStar,
      onUpdateBookMetadata: library.handleUpdateBookMetadata,
      onBulkRemove: library.handleRemoveMany,
      onCreateCollection: library.handleCreateCollection,
      onRenameCollection: library.handleRenameCollection,
      onOpenCollection: library.handleOpenCollection,
      onDeleteCollection: library.handleDeleteCollection,
      onSetBooksCollection: library.handleSetBooksCollection,
    }),
    [
      library.libraryReady,
      library.loadFailure,
      library.retryLoad,
      heldShelfBooks,
      library.books,
      library.pendingBooks,
      library.collections,
      openingBookId,
      library.importingCount,
      library.openImportPicker,
      handleOpenBook,
      library.handleRemoveBook,
      library.handleToggleStar,
      library.handleUpdateBookMetadata,
      library.handleRemoveMany,
      library.handleCreateCollection,
      library.handleRenameCollection,
      library.handleOpenCollection,
      library.handleDeleteCollection,
      library.handleSetBooksCollection,
    ],
  );

  return (
    <ShelfSourceContext.Provider value={shelfSource}>
      <AppPartsContext.Provider value={appParts}>
        <input
          ref={library.importInputRef}
          type="file"
          accept={BOOK_FILE_ACCEPT}
          multiple
          className="hidden"
          onChange={(event) => {
            void library.handleImportSelection(event);
          }}
        />
        <input
          ref={(element) => {
            library.folderInputRef.current = element;
            // Not in React's attribute types; the browser fallback's folder picker.
            element?.setAttribute("webkitdirectory", "");
          }}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => {
            void library.handleFolderSelection(event);
          }}
        />

        {reader.readerBook && (
          // The reader is mounted for the book it holds, read or not. While
          // closing it is an overlay dissolving over the (opaque) shelf
          // that has already remounted underneath; then it stands by with the
          // book: laid out at full size behind the shelf, so opening it again
          // is only showing it, but never painted, focused or reachable.
          // `absolute`, never `fixed` (the page itself does not scroll): WebKit
          // keeps the layers of a scroller for good once a box around it has
          // changed to or from `fixed`, some 30 MB each time a book was closed.
          <div
            className={cn(
              readerExiting && "ra-motion-surface-exit pointer-events-none absolute inset-0 z-40",
              readerStanding && "pointer-events-none invisible absolute inset-0",
            )}
            inert={readerStanding}
            aria-hidden={readerStanding ? true : undefined}
          >
            {/* Fallback shows only if warmup hasn't fetched the chunk yet (rare):
            a quiet paper surface, matching the reader's own pre-render state. */}
            <FeatureErrorBoundary surface="reader" resetKey={reader.readerBook.id}>
              <Suspense fallback={<div className="h-dvh w-full bg-paper" />}>
                <ReaderWorkspace
                  // One mount per book: everything the reader keeps is the
                  // book's, and a session that starts on a standing book keeps it.
                  key={reader.readerBook.id}
                  standby={reader.standby}
                  onStandbyFailure={reader.dropStandby}
                  selectedBook={reader.readerBook}
                  readerSource={reader.readerSource}
                  readerLoadError={reader.readerLoadError}
                  isReaderLoading={reader.isReaderLoading}
                  readerToc={reader.readerToc}
                  currentChapterHref={reader.currentChapterHref}
                  chapterNavigationRequest={reader.chapterNavigationRequest}
                  annotationNavigationRequest={reader.annotationNavigationRequest}
                  fractionNavigationRequest={reader.fractionNavigationRequest}
                  overlayVisible={reader.overlayVisible}
                  overlayOrigin={reader.overlayOrigin}
                  selectedEpubProgress={reader.selectedEpubProgress}
                  readerProgress={reader.readerProgress}
                  currentPage={reader.currentPage}
                  totalPages={reader.totalPages}
                  onCloseReader={() => void closeBook()}
                  onRetryOpen={handleOpenBook}
                  onReimportBook={library.openImportPicker}
                  onOpenSyncAccount={reader.openSyncAccount}
                  onToggleShell={reader.toggleShell}
                  onHideShell={reader.hideShell}
                  onReaderPageChange={reader.handleReaderPageChange}
                  onEpubProgressChange={reader.handleEpubProgressChange}
                  onReaderFractionChange={reader.handleReaderFractionChange}
                  onSeek={reader.handleSeek}
                  onTocChange={reader.setReaderToc}
                  onCurrentChapterChange={reader.setCurrentChapterHref}
                  onBookReady={library.handleBookReady}
                  onChapterSelect={reader.handleChapterSelect}
                  onAnnotationSelect={reader.handleAnnotationSelect}
                />
              </Suspense>
            </FeatureErrorBoundary>
          </div>
        )}

        {/* Also rendered during either handoff: while a book opens it holds
          opaque (then dissolves) as an overlay above the reader; while
          the reader exits it is the opaque in-flow surface underneath. */}
        {(!reader.selectedBook || shelfHandoff !== "idle" || readerExiting) && (
          <main
            className={cn(
              "flex h-dvh flex-col bg-[var(--ra-main-surface-color)] text-fg",
              reader.selectedBook && shelfHandoff !== "idle" && "pointer-events-none absolute inset-0 z-40",
              reader.selectedBook && shelfHandoff === "fading" && "ra-motion-surface-exit",
            )}
          >
            <AppHeader
              activeTopNav={activeTopNav}
              isImporting={library.isImporting}
              onImport={library.openImportPicker}
              onImportFolder={library.openFolderImportPicker}
              onOpenSettings={() => setSettingsOpen(true)}
              onOpenSearch={() => setSearchModalOpen(true)}
              pageSearch={pageSearch}
              searchInMenu={activeTopNav === "agent"}
              onTopNavChange={setActiveTopNav}
              leadingStatus={
                <>
                  <SyncIndicator />
                  <UpdateIndicator />
                </>
              }
              viewControl={
                showsBooks
                  ? {
                      inline: <ShelfViewMenu page={shelfPage} />,
                      menuRow: <ShelfViewMenu page={shelfPage} menuItem />,
                    }
                  : undefined
              }
              moreCommands={
                showsBooks
                  ? shelfCommands
                  : activeTopNav === "annotations" && navigationPlacement === "bottom"
                    ? annotationsCommands
                    : undefined
              }
              actions={activeTopNav === "agent" ? agentHeaderActions : undefined}
              contentRef={pageAreaRef}
              navigationPlacement={navigationPlacement}
            />

            {/* The page column clears a display cutout or navigation bar at the
              window's sides; nothing inside it has those insets left to clear. */}
            <div
              ref={pageAreaRef}
              className={cn(
                "flex min-h-0 flex-1 flex-col overflow-hidden pl-[var(--ra-safe-left)] pr-[var(--ra-safe-right)]",
                // The navigation lies over the end of the page.
                bottomNavStands && "[--ra-safe-bottom:var(--ra-bottom-nav-height)]",
              )}
            >
              {/* The track a swipe moves: the page that shows, and beside it the one being swiped in. */}
              <div ref={pageTrackRef} className="relative min-h-0 flex-1">
                {/* The shelf stays mounted while another page shows, hidden in an
                Activity: coming back reveals the shelf already built instead
                of rebuilding every cover. Hidden, it holds its effects
                (shortcuts, observers, the workspace commit) and re-renders
                only at low priority when the library changes. */}
                <Activity mode={shownPages.includes("shelf") ? "visible" : "hidden"}>
                  <PagePane page="shelf" {...paneProps}>
                    <FeatureErrorBoundary surface="library" resetKey={activeTopNav}>
                      <LibraryWorkspace />
                      {library.libraryReady && activeTopNav === "shelf" && (
                        <WorkspaceCommit surface="shelf" token={workspaceToken} />
                      )}
                    </FeatureErrorBoundary>
                  </PagePane>
                </Activity>
                {shownPages.map(
                  (page) =>
                    page !== "shelf" && (
                      <PagePane key={page} page={page} {...paneProps}>
                        {renderPage(page)}
                      </PagePane>
                    ),
                )}
              </div>
            </div>

            {navigationPlacement === "bottom" && (
              <BottomNavigation
                destinations={primaryDestinations}
                activeTopNav={activeTopNav}
                shown={bottomNavShown}
                stepsAside={showsBooks}
                keyboardOpen={keyboardOpen}
                contentRef={pageAreaRef}
                onNavigate={(topNav) => {
                  // Pressed again, the page's own entry leads back to its start.
                  if (topNav === "shelf" && activeTopNav === "shelf") setActiveCollectionId(null);
                  setActiveTopNav(topNav);
                }}
              />
            )}
          </main>
        )}

        <CommandPalette
          isOpen={searchModalOpen}
          onClose={() => setSearchModalOpen(false)}
          ctx={commandContext}
          extraItems={pluginCommandItems}
          workspaceToken={workspaceToken}
        />

        {settingsMounted && (
          <Suspense fallback={null}>
            <SettingsDialog
              open={settingsOpen}
              workspaceToken={workspaceToken}
              onClose={() => setSettingsOpen(false)}
            />
          </Suspense>
        )}

        {dropImportActive && <DropImportOverlay />}

        <TagManagerDialog open={tagManagerOpen} onClose={() => setTagManagerOpen(false)} />
        <WhatsNewDialog />
        <AlarmRinger />

        {purchaseChannel() === "app-store" && <AppStorePlansDialog />}
        <AIConsentDialog />
        <MarkdownLinkDialog />

        <PluginToastBridge />
        <PluginDialogHost />
        <PluginUriPrompt />
        <PluginInstallConsentDialog />
        <PluginDeletionDialog />
      </AppPartsContext.Provider>
    </ShelfSourceContext.Provider>
  );
}

export default App;
