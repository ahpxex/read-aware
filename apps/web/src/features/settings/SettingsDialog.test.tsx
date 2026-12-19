import { afterAll, beforeAll, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { createStore, Provider } from "jotai";
import { ToastProvider } from "@read-aware/ui";
import { PHONE_VIEWPORT_QUERY } from "@read-aware/ui/media";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost", pretendToBeVisual: true });
// A phone-width viewport. Only that query matches: modules loaded under this
// window read other device traits (a coarse pointer) once and keep them.
dom.window.matchMedia = ((query: string) => ({
  matches: query === PHONE_VIEWPORT_QUERY,
  media: query,
  onchange: null,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  dispatchEvent: () => false,
})) as typeof dom.window.matchMedia;
// jsdom does no layout, so it has no element scrolling.
dom.window.HTMLElement.prototype.scrollTo = () => {};
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  localStorage: dom.window.localStorage,
  HTMLElement: dom.window.HTMLElement,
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

test("a section request opening the closed dialog on a phone lands on that page", async () => {
  const { SettingsDialog } = await import("./SettingsDialog");
  const { settingsSectionRequestAtom } = await import("../../state/ui");
  const { initI18n } = await import("../../i18n");
  await initI18n("en");
  const store = createStore();
  const container = dom.window.document.createElement("div");
  dom.window.document.body.append(container);
  const root = createRoot(container);
  const render = (open: boolean) =>
    act(async () =>
      root.render(
        createElement(
          Provider,
          { store },
          createElement(ToastProvider, null, createElement(SettingsDialog, { open, onClose() {} })),
        ),
      ),
    );

  await render(false);
  // What a reminder notification tap does: request the page, then open.
  await act(async () => store.set(settingsSectionRequestAtom, "about"));
  await render(true);

  // Drilled straight into the page, not left on the section list; the
  // request is consumed so it cannot land again.
  const page = container.ownerDocument.querySelector("[role=dialog]")?.textContent ?? "";
  expect(page).toContain("Version and support.");
  expect(page).not.toContain("Data & Sync");
  expect(store.get(settingsSectionRequestAtom)).toBeNull();
  await act(async () => root.unmount());
});

test("a page a plugin requests is published as the plugin's doing, not a fresh user click", async () => {
  const { SettingsDialog } = await import("./SettingsDialog");
  const { activeSettingsSectionAtom, settingsSectionRequestAtom, workspaceSourcesAtom } = await import(
    "../../state/ui"
  );
  const { actorCause, causalActor, eventCause } = await import("../../platform/domain-actor");
  const { initI18n } = await import("../../i18n");
  await initI18n("en");
  const store = createStore();
  const container = dom.window.document.createElement("div");
  dom.window.document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(
        Provider,
        { store },
        createElement(ToastProvider, null, createElement(SettingsDialog, { open: true, onClose() {} })),
      ),
    ),
  );

  // A plugin navigates the open dialog to a page.
  const plugin = causalActor("plugin:navigator");
  await act(async () => store.set(settingsSectionRequestAtom, "about", plugin));

  expect(store.get(activeSettingsSectionAtom)).toBe("about");
  const sources = store.get(workspaceSourcesAtom);
  // Both the page shown and the consumed request trace back to the plugin.
  expect(eventCause(sources.section)).toBe(actorCause(plugin));
  expect(eventCause(sources.sectionRequest)).toBe(actorCause(plugin));
  await act(async () => root.unmount());
  container.remove();
});
