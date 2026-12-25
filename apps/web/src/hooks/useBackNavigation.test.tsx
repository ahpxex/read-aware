import { afterEach, beforeEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BACK_REQUEST_EVENT, claimBackRequest } from "../platform/back-navigation";
import { useBackInterceptor } from "./useBackInterceptor";
import { nextBackStep, useBackNavigation, type BackLayers } from "./useBackNavigation";

let dom: JSDOM;
let root: Root;
let saved: (readonly [string, PropertyDescriptor | undefined])[];

beforeEach(() => {
  dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  // back-navigation registers its interceptor listener when the module loads,
  // before App renders; in this window it is registered by hand, first.
  dom.window.addEventListener(BACK_REQUEST_EVENT, claimBackRequest);
  root = createRoot(dom.window.document.getElementById("root")!);
});

afterEach(async () => {
  await act(async () => root.unmount());
  for (const [key, descriptor] of saved)
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  dom.window.close();
});

/** What the shell does for one press of the system back button. */
async function back(): Promise<Event> {
  const event = new dom.window.Event(BACK_REQUEST_EVENT, { cancelable: true });
  await act(async () => {
    dom.window.dispatchEvent(event);
  });
  return event;
}

type Shell = { layers: BackLayers; sheetOpen: boolean; backgrounded: number };

/** App's back wiring over its navigation state, with a reader sheet that claims back while open. */
async function mountShell(initial: Partial<BackLayers> & { sheetOpen?: boolean }): Promise<() => Shell> {
  let current!: Shell;
  function ReaderSheet({ onClose }: { onClose: () => void }) {
    useBackInterceptor(() => {
      onClose();
      return true;
    });
    return null;
  }
  function App() {
    const [layers, setLayers] = useState<BackLayers>({
      settingsOpen: false,
      searchOpen: false,
      shelfSelecting: false,
      bookOpen: false,
      pageSearching: false,
      inSecondary: false,
      inCollection: false,
      ...initial,
    });
    const [sheetOpen, setSheetOpen] = useState(initial.sheetOpen ?? false);
    const [backgrounded, setBackgrounded] = useState(0);
    current = { layers, sheetOpen, backgrounded };
    const close = (key: keyof BackLayers) => () => setLayers((value) => ({ ...value, [key]: false }));
    useBackNavigation(layers, {
      settings: close("settingsOpen"),
      search: close("searchOpen"),
      selection: close("shelfSelecting"),
      book: close("bookOpen"),
      pageSearch: close("pageSearching"),
      secondary: close("inSecondary"),
      collection: close("inCollection"),
      background: () => setBackgrounded((count) => count + 1),
    });
    return layers.bookOpen && sheetOpen ? <ReaderSheet onClose={() => setSheetOpen(false)} /> : null;
  }
  await act(async () => root.render(<App />));
  return () => current;
}

test("back unwinds Settings, then the open book, then the shelf, and at the shelf root backgrounds the app", async () => {
  const shell = await mountShell({ settingsOpen: true, bookOpen: true, inCollection: true });

  // Every press is consumed: one that fell through would let Android finish
  // the activity and tear the whole process down (f7e33585).
  expect((await back()).defaultPrevented).toBe(true);
  expect(shell().layers).toMatchObject({ settingsOpen: false, bookOpen: true, inCollection: true });
  expect((await back()).defaultPrevented).toBe(true);
  expect(shell().layers).toMatchObject({ bookOpen: false, inCollection: true });
  expect((await back()).defaultPrevented).toBe(true);
  expect(shell().layers.inCollection).toBe(false);
  expect(shell().backgrounded).toBe(0);

  expect((await back()).defaultPrevented).toBe(true);
  expect(shell().backgrounded).toBe(1);
  expect((await back()).defaultPrevented).toBe(true);
  expect(shell().backgrounded).toBe(2);
});

test("back with a full-screen reader sheet open closes only the sheet, then the book", async () => {
  const shell = await mountShell({ bookOpen: true, sheetOpen: true });

  // The sheet registers after App's listener, yet claims the press first
  // (0dee3f73): the book stays open.
  expect((await back()).defaultPrevented).toBe(true);
  expect(shell().sheetOpen).toBe(false);
  expect(shell().layers.bookOpen).toBe(true);

  expect((await back()).defaultPrevented).toBe(true);
  expect(shell().layers.bookOpen).toBe(false);
  expect(shell().backgrounded).toBe(0);
});

test("each layer is unwound in its order", () => {
  const none: BackLayers = {
    settingsOpen: false,
    searchOpen: false,
    shelfSelecting: false,
    bookOpen: false,
    pageSearching: false,
    inSecondary: false,
    inCollection: false,
  };
  const order: (keyof BackLayers)[] = [
    "settingsOpen",
    "searchOpen",
    "shelfSelecting",
    "bookOpen",
    "pageSearching",
    "inSecondary",
    "inCollection",
  ];
  const steps = ["settings", "search", "selection", "book", "pageSearch", "secondary", "collection"];
  const all = Object.fromEntries(order.map((key) => [key, true])) as BackLayers;
  for (const [index, key] of order.entries()) {
    // With this layer and everything below it open, this layer goes first.
    const open = { ...none, ...Object.fromEntries(order.slice(index).map((below) => [below, true])) };
    expect(nextBackStep(open)).toBe(steps[index] as never);
    expect(nextBackStep({ ...none, [key]: true })).toBe(steps[index] as never);
  }
  expect(nextBackStep(all)).toBe("settings");
  expect(nextBackStep(none)).toBe("background");
});
