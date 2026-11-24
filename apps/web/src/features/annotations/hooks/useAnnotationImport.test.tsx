import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@read-aware/ui";
import { initI18n } from "../../../i18n";
import type { LibraryBook } from "../../library";
import type { ImportedAnnotationRecord } from "../lib/annotation-db";
import type { ImportedSource } from "../lib/import/imported-annotations";
import { useAnnotationImport, type AnnotationImportServices } from "./useAnnotationImport";

const shelf = [
  { id: "dune", title: "Dune", author: "Frank Herbert" },
  { id: "emma", title: "Emma", author: "Jane Austen" },
] as LibraryBook[];

const source: ImportedSource = {
  kind: "kindle",
  skipped: { bookmarks: 2, placeholders: 0, unrecognized: 0 },
  books: [
    {
      title: "Dune (Dune Chronicles)",
      authors: ["Herbert, Frank"],
      annotations: [
        { kind: "highlight", quote: "Fear is the mind-killer." },
        { kind: "highlight", quote: "Not in this edition." },
      ],
    },
    { title: "Unknown Book", authors: [], annotations: [{ kind: "highlight", quote: "x" }] },
  ],
};

function services(commit: (records: readonly ImportedAnnotationRecord[]) => Promise<void>) {
  const released: string[] = [];
  const value: AnnotationImportServices = {
    pick: async () => [{ id: "file-1", size: 10 }],
    read: async () => source,
    release: async (id) => {
      released.push(id);
    },
    deps: {
      locate: async (bookId, quotes) => ({
        contentVersion: "v1",
        sectionIds: ["ch1"],
        skippedSections: 0,
        results: quotes.map((quote) => ({
          incomplete: false,
          matches:
            quote === "Fear is the mind-killer."
              ? [
                  {
                    range: { bookId, contentVersion: "v1", cfi: "epubcfi(/6/2!/4,/1:0,/1:24)" },
                    text: quote,
                    sectionIndex: 0,
                    offset: 0,
                  },
                ]
              : [],
        })),
      }),
      existing: async () => [],
      captureSource: async () => async () => {},
      commit: async (records) => commit(records),
      isTextUnavailable: () => false,
      warn: () => {},
    },
  };
  return { value, released };
}

async function mount(value: AnnotationImportServices) {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost" });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, entry] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: entry });
  await initI18n("en");
  const hook: { current: ReturnType<typeof useAnnotationImport> } = { current: undefined as never };
  function Harness() {
    hook.current = useAnnotationImport(shelf, value);
    return null;
  }
  const root = createRoot(dom.window.document.getElementById("root")!);
  await act(async () => {
    root.render(
      <ToastProvider>
        <Harness />
      </ToastProvider>,
    );
  });
  const restore = async () => {
    act(() => root.unmount());
    // The toast provider clears its timers in a microtask after unmounting.
    await Promise.resolve();
    for (const [key, descriptor] of saved)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
  };
  return { hook, restore };
}

test("choose, review, import: matched books import, unmatched ones wait for the user, files are released", async () => {
  const written: ImportedAnnotationRecord[] = [];
  const { value, released } = services(async (records) => {
    written.push(...records);
  });
  const { hook, restore } = await mount(value);
  try {
    await act(async () => hook.current.open());
    expect(hook.current.state.step).toBe("choose");
    await act(async () => hook.current.choose());
    expect(released).toEqual(["file-1"]);
    const review = hook.current.state;
    if (review.step !== "review") throw new Error(`expected review, got ${review.step}`);
    expect(review.rows.map((row) => [row.title, row.bookId])).toEqual([
      ["Dune (Dune Chronicles)", "dune"],
      ["Unknown Book", null],
    ]);
    expect(review.skipped.bookmarks).toBe(2);
    await act(async () => hook.current.start());
    const done = hook.current.state;
    if (done.step !== "done") throw new Error(`expected done, got ${done.step}`);
    expect(done.report).toEqual({ placed: 1, unplaced: 1, duplicates: 0, textUnavailable: [], failed: [] });
    expect(written.map((record) => record.bookId)).toEqual(["dune", "dune"]);
  } finally {
    await restore();
  }
});

test("closing during the import stops it, and the write in flight does not reopen the dialog", async () => {
  const gate = Promise.withResolvers<void>();
  let commits = 0;
  const { value } = services(async () => {
    commits++;
    await gate.promise;
  });
  const { hook, restore } = await mount(value);
  try {
    await act(async () => hook.current.open());
    await act(async () => hook.current.choose());
    let importing!: Promise<void>;
    await act(async () => {
      importing = hook.current.start();
      await Bun.sleep(0);
    });
    expect(hook.current.state.step).toBe("importing");
    await act(async () => hook.current.close());
    expect(hook.current.state.step).toBe("closed");
    await act(async () => {
      gate.resolve();
      await importing;
    });
    expect(commits).toBe(1);
    expect(hook.current.state.step).toBe("closed");
  } finally {
    await restore();
  }
});
