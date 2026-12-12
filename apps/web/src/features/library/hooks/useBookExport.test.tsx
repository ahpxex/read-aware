import { expect, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@read-aware/ui";
import { initI18n } from "../../../i18n";
import * as bookExport from "../../../platform/book-export";
import * as pickBookFiles from "../lib/pick-book-files";
import type { LibraryBook } from "../lib/library-types";
import { useBookExport } from "./useBookExport";

test("a bulk export surfaces the open folder panel on a second click and reports a partial export", async () => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost" });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  let pickFolder!: (token: string | null) => void;
  const spies = [
    spyOn(bookExport, "canExportBookFiles").mockReturnValue(true),
    spyOn(bookExport, "chooseExportFolder").mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          pickFolder = resolve;
        }),
    ),
    spyOn(bookExport, "exportBookFiles").mockResolvedValue({
      cancelled: false,
      results: [
        { status: "exported", bookId: "a", fileName: "A.epub" },
        { status: "exported", bookId: "b", fileName: "B.epub" },
        { status: "unavailable", bookId: "c" },
      ],
    }),
    spyOn(pickBookFiles, "focusBookPickerNative").mockResolvedValue(undefined),
  ];
  const [, chooseFolder, exportFiles, focusPanel] = spies;
  const books = ["a", "b", "c"].map((id) => ({ id, title: id.toUpperCase() })) as LibraryBook[];
  let flow!: ReturnType<typeof useBookExport>;
  function Harness() {
    flow = useBookExport();
    return null;
  }
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    await initI18n("en");
    await act(async () => {
      root.render(
        <ToastProvider>
          <Harness />
        </ToastProvider>,
      );
    });

    let first!: Promise<boolean>;
    await act(async () => {
      first = flow.exportBooks(books);
    });
    // The panel is still open: the button brings it forward instead of doing nothing.
    let second!: boolean;
    await act(async () => {
      second = await flow.exportBooks(books);
    });
    expect(second).toBe(false);
    expect(focusPanel).toHaveBeenCalledTimes(1);
    expect(chooseFolder).toHaveBeenCalledTimes(1);

    let exported!: boolean;
    await act(async () => {
      pickFolder("grant");
      exported = await first;
    });
    expect(exported).toBe(true);
    expect(exportFiles).toHaveBeenCalledWith(["a", "b", "c"], "grant");
    expect(dom.window.document.body.textContent).toContain("Exported 2 of 3");
    expect(dom.window.document.body.textContent).not.toContain("{{");

    // Once the panel has closed, a click opens a new one rather than focusing.
    let cancelled!: Promise<boolean>;
    await act(async () => {
      cancelled = flow.exportBooks(books);
    });
    await act(async () => {
      pickFolder(null);
      expect(await cancelled).toBe(false);
    });
    expect(chooseFolder).toHaveBeenCalledTimes(2);
    expect(focusPanel).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => {
      root.unmount();
    });
    for (const spy of spies) spy.mockRestore();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
