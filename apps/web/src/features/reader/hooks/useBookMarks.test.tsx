import { expect, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { AppError, ERR_DB_LOCKED } from "@read-aware/core";
import * as db from "@/features/annotations/lib/annotation-db";
import type { Observed } from "@/features/annotations/lib/annotation-types";
import { useBookMarks, type BookMarks } from "./useBookMarks";

const base = {
  bookId: "book",
  cfiRange: null,
  chapterHref: null,
  createdAt: "2026-12-15",
  updatedAt: "2026-12-15",
  revision: "ann1:test",
};
const highlight = { ...base, id: "h", type: "highlight", text: "quote", color: "yellow" } as Observed;
const ask = { ...base, id: "a", type: "ask", text: "question" } as Observed;

test("a failed marks read keeps what it threw, and retry reads again and drops ask traces", async () => {
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
  const values = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const globals = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const root = createRoot(dom.window.document.getElementById("root")!);
  const locked = new AppError(ERR_DB_LOCKED, "database is locked", { retryable: true });
  const list = spyOn(db, "listAnnotations").mockRejectedValueOnce(locked);
  let state: BookMarks | undefined;
  function Probe() {
    state = useBookMarks("book");
    return null;
  }
  try {
    await act(async () => root.render(<Probe />));
    expect(state).toMatchObject({ marks: [], failed: true, error: locked });

    list.mockResolvedValueOnce([highlight, ask]);
    await act(async () => state!.retry());
    expect(state).toMatchObject({ marks: [highlight], failed: false, error: undefined });
    expect(list).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenLastCalledWith({ bookId: "book" });
  } finally {
    await act(async () => root.unmount());
    list.mockRestore();
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
