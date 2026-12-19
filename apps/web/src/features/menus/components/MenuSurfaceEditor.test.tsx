import { afterAll, beforeAll, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { initI18n } from "../../../i18n";
import { menuConfigAtom } from "../state/menu-config";
import { MenuSurfaceEditor } from "./MenuSurfaceEditor";

const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost" });
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  localStorage: dom.window.localStorage,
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

/** What a drag event carries, recorded: WebKit only starts a drag that has data. */
function dataTransfer() {
  const data = new Map<string, string>();
  return {
    data,
    effectAllowed: "uninitialized",
    dropEffect: "none",
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
  };
}

function fire(target: Element, type: string, transfer: ReturnType<typeof dataTransfer>) {
  const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: transfer });
  target.dispatchEvent(event);
}

// a98c9604: WebKit refuses to start an HTML5 drag whose dataTransfer holds no
// data, so dragging an item in Customize did nothing at all in the app.
test("dragging an item gives the drag a payload, and dropping it before another reorders the bar", async () => {
  const store = createStore();
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    await act(async () => {
      root.render(
        <Provider store={store}>
          <MenuSurfaceEditor surface="primaryNav" />
        </Provider>,
      );
    });
    const before = [...store.get(menuConfigAtom).primaryNav.visible];
    expect(before.length).toBeGreaterThan(1);
    const items = () => [...dom.window.document.querySelectorAll("[draggable='true']")];
    const [first, second] = items();
    if (!first || !second) throw new Error("The bar renders no draggable items");

    const transfer = dataTransfer();
    await act(async () => fire(second, "dragstart", transfer));
    expect(transfer.data.get("text/plain")).toBe(before[1]);
    expect(transfer.effectAllowed).toBe("move");

    await act(async () => {
      fire(first, "dragover", transfer);
      fire(first, "drop", transfer);
      fire(second, "dragend", transfer);
    });
    expect(store.get(menuConfigAtom).primaryNav.visible.slice(0, 2)).toEqual([before[1], before[0]]);
  } finally {
    await act(async () => root.unmount());
  }
});
