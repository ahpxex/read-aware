import { expect, test } from "bun:test";

// The real overlay, not a harness that restates its attributes: a closed dock
// is moved off-screen with transforms and stays in the DOM, so without `inert`
// a composer that kept focus would take keystrokes the reader cannot see.
if (process.env.READER_SHELL_INERT_CASE === "1") {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost", pretendToBeVisual: true });
  Object.defineProperty(dom.window, "matchMedia", {
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    localStorage: dom.window.localStorage,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    // jsdom lays nothing out, so no size ever changes.
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  const { act, useLayoutEffect } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ToastProvider } = await import("@read-aware/ui");
  const { initI18n } = await import("@/i18n");
  const { readingRuntime } = await import("@/domain/reading-runtime");
  const { readerPanels } = await import("@/services/reader-panels");
  const { useReaderControls } = await import("../hooks/useReaderControls");
  const { ReaderShellOverlay } = await import("./ReaderShellOverlay");
  const { BookChatProvider } = await import("@/features/ai/components/BookChatProvider");
  type LibraryBook = import("@/features/library/lib/library-types").LibraryBook;

  const book: LibraryBook = {
    id: "book-1",
    title: "Pale Fire",
    author: "Vladimir Nabokov",
    format: "epub",
    fileName: "pale-fire.epub",
    mimeType: "application/epub+zip",
    fileSize: 1,
    coverUrl: null,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    fileLocal: true,
    annotationCount: 0,
    coverVersion: null,
    createdAt: "2026-01-02T09:00:00.000Z",
    updatedAt: "2026-06-28T19:00:00.000Z",
    lastOpenedAt: "2026-06-28T19:00:00.000Z",
    progressPercent: 0,
    readingStatus: "reading",
    progress: null,
  };

  await initI18n("en");
  const sessionId = readingRuntime.begin(book.id);
  const at = { bookId: book.id, contentVersion: "v1", cfi: "start" };
  readingRuntime.attach(sessionId, { navigate: async () => at, step: async () => at }, at);

  function Reader() {
    const controls = useReaderControls();
    useLayoutEffect(() => readingRuntime.bindControls(sessionId, controls.controls), [controls.controls]);
    return (
      <BookChatProvider bookId={book.id} bookTitle={book.title}>
        <ReaderShellOverlay
          visible={controls.visible}
          visibilityOrigin={controls.origin}
          onBack={() => {}}
          book={book}
        />
      </BookChatProvider>
    );
  }

  const doc = dom.window.document;
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    });
  const chat = () => doc.querySelector<HTMLElement>('section[aria-label="Chat"]')!;
  const contents = () => doc.querySelector<HTMLElement>('section[aria-label="Table of contents"]')!;
  const topBar = () => doc.querySelector<HTMLElement>('[data-tauri-drag-region="deep"]')!;
  const composer = () => chat().querySelector<HTMLTextAreaElement>("textarea")!;

  const root = createRoot(doc.getElementById("root")!);
  await act(async () =>
    root.render(
      <ToastProvider>
        <Reader />
      </ToastProvider>,
    ),
  );
  await settle();

  test("with the chrome hidden and the docks closed, the bar and both docks are inert", () => {
    expect(composer()).toBeTruthy();
    expect(chat().hasAttribute("inert")).toBe(true);
    expect(contents().hasAttribute("inert")).toBe(true);
    expect(topBar().hasAttribute("inert")).toBe(true);
  });

  test("opening the chat lifts inert from it alone and puts the caret in its composer", async () => {
    await act(async () => {
      void readerPanels.setPanel("chat", true, undefined, { bookId: book.id, sessionId });
    });
    await settle();
    expect(chat().hasAttribute("inert")).toBe(false);
    expect(topBar().hasAttribute("inert")).toBe(false);
    expect(contents().hasAttribute("inert")).toBe(true);
    expect(doc.activeElement).toBe(composer());
  });

  test("closing the chat makes it inert again, composer and all", async () => {
    await act(async () => {
      void readerPanels.setPanel("chat", false, undefined, { bookId: book.id, sessionId });
    });
    await settle();
    expect(chat().hasAttribute("inert")).toBe(true);
    expect(chat().contains(composer())).toBe(true);
    await act(async () => root.unmount());
    readingRuntime.closed();
  });
} else {
  test("isolated reader shell overlay inert contract", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, READER_SHELL_INERT_CASE: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("3 pass");
  }, 60_000);
}
