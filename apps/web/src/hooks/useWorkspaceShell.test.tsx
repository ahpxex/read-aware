import { afterAll, beforeAll, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { createStore, Provider, useAtomValue } from "jotai";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { LibraryBook } from "../features/library/lib/library-types";
import { libraryBooksAtom, libraryCollectionsAtom, libraryReadyAtom } from "../features/library/state/library-store";
import { actorCause, causalActor, eventCause } from "../platform/domain-actor";
import { activeCollectionAtom, shelfSelectionAtom, workspaceSourcesAtom } from "../state/ui";
import { useWorkspaceShell } from "./useWorkspaceShell";

const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
};
const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
beforeAll(() => {
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
});
afterAll(() => {
  for (const [key, descriptor] of saved)
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  dom.window.close();
});

const book = (id: string, collectionId: string | null = null) => ({ id, collectionId }) as LibraryBook;

/** The shell as App mounts it: fed from the library projection. */
function Shell() {
  const books = useAtomValue(libraryBooksAtom);
  const collections = useAtomValue(libraryCollectionsAtom);
  const ready = useAtomValue(libraryReadyAtom);
  useWorkspaceShell(false, books, collections, ready);
  return null;
}

async function mountShell(store: ReturnType<typeof createStore>) {
  const container = dom.window.document.createElement("div");
  dom.window.document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(Provider, { store }, createElement(Shell))));
  return async () => {
    await act(async () => root.unmount());
    container.remove();
  };
}

test("a library refresh the agent caused carries its cause into the shelf selection it prunes", async () => {
  const store = createStore();
  store.set(libraryBooksAtom, [book("kept"), book("removed")], "system");
  store.set(libraryReadyAtom, true);
  store.set(shelfSelectionAtom, { active: true, ids: ["kept", "removed"] });
  const unmount = await mountShell(store);
  try {
    // The agent deletes a selected book; the refresh lands under its cause.
    const agent = causalActor("agent");
    await act(async () => store.set(libraryBooksAtom, [book("kept")], agent));

    expect(store.get(shelfSelectionAtom)).toEqual({ active: true, ids: ["kept"] });
    // The pruned selection is the agent's doing, not a fresh user action.
    expect(eventCause(store.get(workspaceSourcesAtom).selection)).toBe(actorCause(agent));
  } finally {
    await unmount();
  }
});

test("a collection the agent deleted leaves the shelf, and its selection, under the agent's cause", async () => {
  const store = createStore();
  store.set(libraryBooksAtom, [book("inside", "shelved"), book("outside")], "system");
  store.set(libraryCollectionsAtom, [{ id: "shelved" }] as never, "system");
  store.set(libraryReadyAtom, true);
  store.set(activeCollectionAtom, "shelved");
  store.set(shelfSelectionAtom, { active: true, ids: ["inside"] });
  const unmount = await mountShell(store);
  try {
    const agent = causalActor("agent");
    await act(async () => store.set(libraryCollectionsAtom, [], agent));

    // Back at the top level, where the selected book is not shown.
    expect(store.get(activeCollectionAtom)).toBeNull();
    expect(store.get(shelfSelectionAtom)).toEqual({ active: true, ids: [] });
    const sources = store.get(workspaceSourcesAtom);
    expect(eventCause(sources.collection)).toBe(actorCause(agent));
    expect(eventCause(sources.selection)).toBe(actorCause(agent));
  } finally {
    await unmount();
  }
});
