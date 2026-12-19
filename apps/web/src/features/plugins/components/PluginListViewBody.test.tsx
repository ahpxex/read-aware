import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { initI18n } from "../../../i18n";
import type { PluginListView } from "../lib/plugin-types";
import { PluginListViewBody } from "./PluginListViewBody";

const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost", pretendToBeVisual: true });
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  localStorage: dom.window.localStorage,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  // jsdom does no layout; the tab indicator only measures.
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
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
beforeEach(() => dom.window.localStorage.clear());

const view: PluginListView = {
  kind: "list",
  title: "Saved words",
  timeline: true,
  items: [{ id: "word", title: "word", timestamp: new Date().toISOString() }],
};

/** Mounts a timeline list; returns the selected tab's label and a way to pick another. */
async function mountTimeline(viewStateKey?: string) {
  const container = dom.window.document.createElement("div");
  dom.window.document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(createElement(PluginListViewBody, { view, busy: false, onResult: async () => {}, viewStateKey })),
  );
  const tabs = () => [...container.querySelectorAll<HTMLElement>("[role=tab]")];
  return {
    selected: () => tabs().find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent,
    choose: (label: string) =>
      act(async () => {
        tabs()
          .find((tab) => tab.textContent === label)!
          .click();
      }),
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

test("a timeline opens on Today and a reopen restores the range chosen for its view", async () => {
  const first = await mountTimeline("dictionary:notebook");
  // The freshest slice, not everything ever saved.
  expect(first.selected()).toBe("Today");
  await first.choose("This month");
  expect(first.selected()).toBe("This month");
  await first.unmount();

  const reopened = await mountTimeline("dictionary:notebook");
  expect(reopened.selected()).toBe("This month");
  await reopened.unmount();

  // The choice belongs to that view alone.
  const other = await mountTimeline("other:view");
  expect(other.selected()).toBe("Today");
  await other.unmount();
});

test("a timeline without a view key remembers nothing", async () => {
  const first = await mountTimeline();
  await first.choose("This week");
  expect(first.selected()).toBe("This week");
  await first.unmount();
  expect(dom.window.localStorage.length).toBe(0);

  const reopened = await mountTimeline();
  expect(reopened.selected()).toBe("Today");
  await reopened.unmount();
});
