import { expect, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { AppError, ERR_DB_LOCKED } from "@read-aware/core";
import * as domain from "../../../domain/annotations";
import { useAnnotationCounts, type AnnotationCounts } from "./useAnnotationCounts";

test("counts come from the per-book aggregate, past the 100-row public page, and a failed read says so until a refresh recovers", async () => {
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
  const values = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const globals = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const root = createRoot(dom.window.document.getElementById("root")!);
  const locked = new AppError(ERR_DB_LOCKED, "database is locked", { retryable: true });
  const count = spyOn(domain, "countAllAnnotations").mockRejectedValueOnce(locked);
  let state: AnnotationCounts | undefined;
  function Probe() {
    state = useAnnotationCounts();
    return null;
  }
  try {
    await act(async () => root.render(<Probe />));
    expect(state).toMatchObject({ loadFailed: true, loadError: locked, total: 0, isLoading: false });
    expect(state!.byBook.size).toBe(0);

    count.mockResolvedValueOnce([
      { bookId: "first", notes: 3, highlights: 250 },
      { bookId: "second", notes: 11, highlights: 0 },
    ]);
    await act(async () => state!.refresh());
    expect(state).toMatchObject({
      loadFailed: false,
      loadError: undefined,
      notes: 14,
      highlights: 250,
      total: 264,
      isLoading: false,
    });
    expect(state!.byBook.get("first")).toEqual({ notes: 3, highlights: 250, total: 253 });
    expect(state!.byBook.get("second")).toEqual({ notes: 11, highlights: 0, total: 11 });
    expect(count).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    count.mockRestore();
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
