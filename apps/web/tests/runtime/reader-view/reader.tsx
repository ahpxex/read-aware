/**
 * The reader view as the workspace mounts it, over the real engine: its own
 * components, hooks and domain code in a page with a layout engine, with only
 * the native side answered (`tests/helpers/native-shell.ts`). What a test
 * reads back is what the workspace is told (`reader.told`) and what stands on
 * the page.
 */
import { useSyncExternalStore, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { within } from "storybook/test";
import { ToastProvider } from "@read-aware/ui";
import { readingRuntime } from "@/domain/reading-runtime";
import type { FoliateView } from "@/features/reader/lib/foliate-engine";
import { retainBook } from "@/features/reader/lib/book-lifetime";
import { parseBookFile } from "@/features/reader/lib/parse-book";
import type { LoadedBook, ReadingCursor, TocEntry } from "@/features/reader/lib/reader-types";
import { FoliateReaderView } from "@/features/reader/components/FoliateReaderView";
import { useReadingModeControl } from "@/features/reader/hooks/useReadingModeControl";
import { writeTextUnitModeState } from "@/features/reader/lib/text-unit-mode-state";
import type { RegisteredReaderMode } from "@/features/plugins/lib/plugin-types";
import { DEFAULT_READER_SETTINGS, type ReaderSettings } from "@/features/settings/lib/reader-settings";
import type { LibraryBook, ReaderProgress } from "@/features/library/lib/library-types";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import type { NativeShell } from "@tests/helpers/native-shell";
import { assert, equal, quiet, until } from "./checks";

type ViewProps = ComponentProps<typeof FoliateReaderView>;

/** What the reader told the workspace, in order. */
export type Told = {
  progress: ReaderProgress[];
  pages: Array<{ current: number; total: number }>;
  fractions: number[];
  chapters: Array<string | null>;
  toc: TocEntry[][];
  cursors: ReadingCursor[];
  ready: number;
  fixedLayout: boolean[];
  activity: number;
  closed: number;
  retried: number;
  unitSteps: number;
  modeExits: number;
  standbyFailures: number;
};

export type Reader = {
  bookId: string;
  told: Told;
  settings: ReaderSettings;
  /** Whether the workspace shows its chrome, as the reader's taps and scrolls left it. */
  shell: { readonly visible: boolean; show(visible: boolean): Promise<void> };
  /** Give the reader new props, as the workspace does. */
  set(props: Partial<ViewProps>): Promise<void>;
  /** Turn the book's reading mode on or off, as the workspace's button does. */
  setMode(active: boolean): Promise<void>;
  /** Starts the reading session, for a reader opened on standby. */
  startReading(): Promise<void>;
  endReading(): Promise<void>;
  /** The open engine's element. */
  view(): FoliateView;
  /** The document of the section being read. */
  page(): Document;
  /** How far into the book the page shown is, 0..1, as the reader last reported it. */
  place(): number;
  /** An element of the page being read, by id. */
  inPage(id: string): HTMLElement;
  /** Testing Library over the reader's own surface. */
  screen: ReturnType<typeof within>;
  unmount(): Promise<void>;
};

export type OpenOptions = {
  /** The book opened before under this id, with what the reader keeps for it. */
  bookId?: string;
  book?: Partial<LibraryBook>;
  file?: File;
  /** Instead of a file: the content itself, for books that fail or take long to open. */
  content?: LoadedBook["content"];
  /** Open the book at its start, whatever the saved place. */
  startOver?: boolean;
  settings?: Partial<ReaderSettings>;
  /** The reading mode the book was last read in. */
  mode?: RegisteredReaderMode;
  props?: Partial<ViewProps>;
  /** Do not wait for the reading session to be ready. */
  opening?: boolean;
};

let mounted: Reader | null = null;
let count = 0;

export function answerReader(native: NativeShell): void {
  native
    .answer("local_device_get", { deviceId: "device-test", lastHlcWallMs: null, lastHlcCounter: null })
    .answer("set_kv_batch", null)
    .answer("set_kv", null)
    .answer("delete_kv", null)
    .answer("text_services_list", { lookUp: false, share: false, apps: [] })
    .answer("reading_fonts_stored", [])
    .answer("reading_font_keep", null)
    .answer("annotations_list", [])
    .answer("ai_chat_book_threads", { messages: [], marks: [] });
}

export async function openReader(options: OpenOptions = {}): Promise<Reader> {
  if (mounted) throw new Error("A reader is still mounted");
  const bookId = options.bookId ?? `book-${++count}`;
  const selectedBook: LibraryBook = {
    ...libraryBookRow(bookId, { title: "Moby-Dick", author: "Herman Melville" }),
    coverUrl: null,
    ...options.book,
  };
  const content =
    options.content ??
    parseBookFile(options.file!).then((book) => ({ book, contentVersion: `version-${bookId}`, provider: null }));
  // The session holds the book for as long as it is the one in the reader, so
  // an engine re-opened for another layout finds it open.
  const held = content.then(({ book }) => retainBook(book));
  const initialBook: LoadedBook = {
    fileName: selectedBook.fileName,
    format: selectedBook.format,
    ...(options.startOver ? { resetPosition: true } : {}),
    content,
  };
  const settings: ReaderSettings = {
    ...DEFAULT_READER_SETTINGS,
    fontFamily: "system:serif",
    readingMode: "paginated-single",
    fixedLayoutReadingMode: "paginated-single",
    ...options.settings,
  };

  const told: Told = {
    progress: [],
    pages: [],
    fractions: [],
    chapters: [],
    toc: [],
    cursors: [],
    ready: 0,
    fixedLayout: [],
    activity: 0,
    closed: 0,
    retried: 0,
    unitSteps: 0,
    modeExits: 0,
    standbyFailures: 0,
  };
  let shellVisible = false;
  let props: ViewProps = {
    selectedBook,
    initialBook,
    readerSettings: settings,
    onContentClick: () => change(() => (shellVisible = !shellVisible)),
    onContentScroll: () => change(() => (shellVisible = false)),
    onReadingActivity: () => told.activity++,
    onPageChange: (current, total) => told.pages.push({ current, total }),
    // The library keeps the place, and the reader is given it back.
    onProgressChange: (progress) => {
      told.progress.push(progress);
      change(() => (props = { ...props, initialProgress: progress }));
    },
    onFractionChange: (fraction) => told.fractions.push(fraction),
    onTocChange: (entries) => told.toc.push(entries),
    onCurrentChapterChange: (href) => told.chapters.push(href),
    onReadingCursorChange: (cursor) => told.cursors.push(cursor),
    onBookReady: () => told.ready++,
    onFixedLayoutChange: (fixed) => told.fixedLayout.push(fixed),
    onCloseReader: () => told.closed++,
    onRetryOpen: () => told.retried++,
    onTextUnitModeStep: () => {
      told.unitSteps++;
      change(() => (shellVisible = false));
    },
    onStandbyFailure: () => told.standbyFailures++,
    ...options.props,
  };

  // The workspace's part: it holds the chrome's visibility and the requests.
  let revision = 0;
  const listeners = new Set<() => void>();
  function change(update: () => void) {
    update();
    revision++;
    for (const listener of listeners) listener();
  }
  let setModeActive: (active: boolean) => void;
  function Workspace() {
    useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => revision,
    );
    const mode = useReadingModeControl(bookId, props.textUnitModeSupport !== "unsupported", !props.standby);
    setModeActive = mode.setActive;
    return (
      <FoliateReaderView
        textUnitMode={props.standby ? null : mode.mode}
        textUnitModeActive={mode.request.active}
        modeController={mode.controller}
        modeRequest={mode.request}
        onModeUnitChange={mode.setUnit}
        onExitTextUnitMode={() => {
          told.modeExits++;
          mode.setActive(false);
        }}
        {...props}
        shellVisible={shellVisible}
      />
    );
  }

  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;overflow:hidden";
  document.body.append(host);
  if (options.mode)
    await writeTextUnitModeState(bookId, {
      active: true,
      modeKey: options.mode.key,
      unitId: options.mode.defaultUnitId,
      resting: null,
      contentVersion: null,
    });
  if (!props.standby) readingRuntime.begin(bookId, undefined, "user");
  const root = createRoot(host);
  root.render(
    <ToastProvider>
      <Workspace />
    </ToastProvider>,
  );

  const reader: Reader = {
    bookId,
    told,
    settings,
    shell: {
      get visible() {
        return shellVisible;
      },
      async show(visible) {
        change(() => (shellVisible = visible));
        await quiet(0);
      },
    },
    async set(next) {
      change(() => (props = { ...props, ...next }));
      await quiet(0);
    },
    async setMode(active) {
      setModeActive(active);
      await quiet(0);
    },
    async startReading() {
      readingRuntime.begin(bookId, undefined, "user");
      await until(() => equal(readingRuntime.snapshot().status, "ready", "reading status"));
    },
    async endReading() {
      readingRuntime.closed();
      await quiet(0);
    },
    view() {
      const view = host.querySelector("foliate-view");
      assert(view, "No engine is mounted");
      return view as FoliateView;
    },
    page() {
      const contents = reader.view().renderer?.getContents() ?? [];
      const current = reader.view().lastLocation?.section.current;
      const content = contents.find((entry) => entry.index === current) ?? contents[0];
      assert(content, "No page is loaded");
      return content.doc;
    },
    place() {
      const fraction = told.fractions.at(-1);
      assert(fraction !== undefined, "The reader has not said where it is");
      return fraction;
    },
    inPage(id) {
      const element = reader.page().getElementById(id);
      assert(element, `No #${id} on the page`);
      return element;
    },
    screen: within(document.body),
    async unmount() {
      root.unmount();
      if (readingRuntime.snapshot().sessionId) readingRuntime.closed();
      // The engine closes after the unmount; give a late failure its turn.
      await quiet(0);
      host.remove();
      mounted = null;
      await (await held)();
    },
  };
  mounted = reader;
  // The reader's window has the keyboard, as the app's does when a book opens.
  window.focus();
  if (!options.opening) {
    if (props.standby) await until(() => assert(told.pages.length > 0, "The book did not open"));
    else await until(() => equal(readingRuntime.snapshot().status, "ready", "reading status"));
  }
  return reader;
}

/** Unmounts whatever reader a test left standing. */
export async function closeReader(): Promise<void> {
  await mounted?.unmount();
}
