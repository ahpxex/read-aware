import { afterAll, beforeAll, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { createStore, Provider } from "jotai";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { initI18n } from "../../../i18n";
import { CORE_MENU_DEFAULTS, menuConfigAtom, type MenuSurface } from "../../menus/state/menu-config";
import { shelfViewControl } from "../components/header.fixtures";
import { useShelfHeaderEntries, type ShelfHeaderEntries } from "./useShelfHeaderEntries";

const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  localStorage: dom.window.localStorage,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
};
const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
beforeAll(async () => {
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  await initI18n("en");
});
afterAll(() => {
  for (const [key, descriptor] of saved)
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  dom.window.close();
});

const layout = (surface: MenuSurface) => ({ visible: [...CORE_MENU_DEFAULTS[surface]], overflow: [] });

/** The shelf header's entries with the shelf view placed in the "More" menu. */
async function entriesWithViewControlInMore(): Promise<ShelfHeaderEntries> {
  const store = createStore();
  store.set(menuConfigAtom, {
    primaryNav: layout("primaryNav"),
    shelfHeader: {
      visible: CORE_MENU_DEFAULTS.shelfHeader.filter((id) => id !== "core:viewControl"),
      overflow: ["core:importFolder", "core:viewControl"],
    },
    readerHeader: layout("readerHeader"),
    readerToolbar: layout("readerToolbar"),
    selection: layout("selection"),
  });
  let result: ShelfHeaderEntries | undefined;
  function Probe() {
    result = useShelfHeaderEntries({
      activeTopNav: "shelf",
      isImporting: false,
      onImport() {},
      onImportFolder() {},
      onOpenSettings() {},
      onOpenSearch() {},
      onTopNavChange() {},
      viewControl: shelfViewControl,
    });
    return null;
  }
  const root = createRoot(dom.window.document.getElementById("root")!);
  await act(async () => root.render(createElement(Provider, { store }, createElement(Probe))));
  await act(async () => root.unmount());
  if (!result) throw new Error("the hook did not render");
  return result;
}

test("a widget the user moved into the More menu stays there, as its own row", async () => {
  const { visible, overflow } = await entriesWithViewControlInMore();
  // Not pulled back inline beside the dots trigger.
  expect(visible.map((entry) => entry.id)).not.toContain("core:viewControl");
  const row = overflow.find((entry) => entry.id === "core:viewControl");
  // The menu row is the widget's own row rendering, not the inline trigger.
  expect(row?.overflow).toEqual({ id: "core:viewControl", row: shelfViewControl.menuRow });
  expect(overflow.map((entry) => entry.id)).toEqual(["core:importFolder", "core:viewControl"]);
});
