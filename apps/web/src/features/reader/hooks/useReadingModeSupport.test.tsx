/**
 * Whether a PDF can be read sentence by sentence, as the desktop app decides
 * it: `useReadingModeSupport`, the library domain's text-state query and the
 * book text repository over its native storage, with only the native store
 * answered (`library_get_book`, `get_blob_info`, `book_text_state`). A change
 * to the book's text arrives as the text store announces it
 * (`book-text-changed`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { emitAppEvent } from "@/platform/app-events";
import { useReadingModeSupport } from "./useReadingModeSupport";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const BOOK = "book-scan";
const SHA = "a".repeat(64);

/** The PDF in the library, its file on this device. */
function storePdf() {
  app.native.answer("library_get_book", ({ id }: { id: string }) => ({
    id,
    title: "Field Notes",
    author: "",
    format: "pdf",
    fileName: "field-notes.pdf",
    mimeType: "application/pdf",
    fileSize: 1,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    coverVersion: null,
    fileLocal: true,
    annotationCount: 0,
    createdAt: "2026-12-20",
    updatedAt: "2026-12-20",
    lastOpenedAt: null,
    progressPercent: 0,
    readingStatus: "unread",
    progress: null,
    progressObservedAt: null,
    progressObservedCounter: null,
  }));
  app.native.answer("get_blob_info", { key: `bookfile:${BOOK}`, sha256: SHA, size: 1 });
}

/** The book's text as extracted to the end: with a text layer or without (a scan). */
const extracted = (hasText: boolean) => ({
  contentVersion: `sha256:${SHA}`,
  generation: hasText ? "g2" : "g1",
  sectionCount: 3,
  required: 3,
  completed: 3,
  failures: [],
  unsupported: [],
  hasText,
  finalized: true,
  extractedAt: "2026-12-21T00:00:00.000Z",
  chapterCount: 1,
});

function SupportHarness() {
  const support = useReadingModeSupport(BOOK, "pdf", true);
  return <p>Sentence mode: {support}</p>;
}

test("a scanned PDF is not offered sentence mode, and one found to have text is", async () => {
  storePdf();
  let run = extracted(false);
  app.native.answer("book_text_state", () => run);
  await app.render(<SupportHarness />);
  await app.screen.findByText("Sentence mode: unsupported");

  // Recognised text published for the same file.
  run = extracted(true);
  emitAppEvent("book-text-changed", { bookId: BOOK });

  expect(await app.screen.findByText("Sentence mode: supported")).toBeDefined();
});

test("an earlier read answering after a newer one does not undo what the newer one found", async () => {
  storePdf();
  // The first read is slow: it looked before the text was published.
  let answerFirst!: () => void;
  let reads = 0;
  app.native.answer("book_text_state", () => {
    reads++;
    if (reads === 1) return new Promise((resolve) => (answerFirst = () => resolve(extracted(false))));
    return extracted(true);
  });
  await app.render(<SupportHarness />);
  await eventually(() => expect(reads).toBe(1));

  emitAppEvent("book-text-changed", { bookId: BOOK });
  await app.screen.findByText("Sentence mode: supported");

  answerFirst();
  await eventually(() => expect(app.native.callsTo("library_get_book").length).toBeGreaterThanOrEqual(4));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(app.screen.getByText(/^Sentence mode/).textContent).toBe("Sentence mode: supported");
});

test("a text state that cannot be read keeps the mode on offer rather than calling the book a scan", async () => {
  storePdf();
  app.native.fail("book_text_state", "db/locked", "database is locked");
  await app.render(<SupportHarness />);

  expect(await app.screen.findByText("Sentence mode: supported")).toBeDefined();
});
