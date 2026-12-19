import { afterAll, beforeAll, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { ToastProvider } from "@read-aware/ui";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { initI18n } from "../../../i18n";
import type { LibraryBook } from "../../library/lib/library-types";
import { book } from "./book-dialogs.fixtures";
import { ShelfSelectionToolbar } from "./ShelfSelectionToolbar";

const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  IS_REACT_ACT_ENVIRONMENT: true,
};
const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);

beforeAll(async () => {
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  Object.defineProperty(dom.window, "matchMedia", { value: () => ({ matches: false, addEventListener() {} }) });
  await initI18n("en");
});
afterAll(() => {
  for (const [key, descriptor] of saved)
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  dom.window.close();
});

/** Renders the bar for a selection of `count` ids, of which `selected` have a record. */
async function editButtonFor(selected: LibraryBook[], count: number) {
  const container = dom.window.document.getElementById("root")!;
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(ShelfSelectionToolbar, {
          selected,
          count,
          total: 5,
          collections: [],
          onSelectAll() {},
          onClear() {},
          onAssignCollection() {},
          onCreateCollection: async () => null,
          onRemove() {},
          onEdited() {},
          onDone() {},
        }),
      ),
    ),
  );
  const button = dom.window.document.querySelector<HTMLButtonElement>("button[aria-label='Edit selected books']");
  const disabled = button?.disabled;
  await act(async () => root.unmount());
  return { found: Boolean(button), disabled };
}

test("batch edit stays off while the selection holds only imports in flight", async () => {
  // Two ids are selected, but both are imports still running: neither has a
  // record the edit dialog could change.
  expect(await editButtonFor([], 2)).toEqual({ found: true, disabled: true });
});

test("batch edit turns on once the selection holds one book with a record", async () => {
  // One real book among imports in flight is enough to edit.
  expect(await editButtonFor([book], 3)).toEqual({ found: true, disabled: false });
});
