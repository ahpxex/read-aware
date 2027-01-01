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
  Node: dom.window.Node,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  // jsdom has no layout to observe; the Plugins page's tabs ask for it.
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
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
  const { settingsSectionRequestAtom } = await import("@/state/ui");
  const { initI18n } = await import("@/i18n");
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
  expect(page).toContain("Diagnostics");
  expect(page).not.toContain("Data & Sync");
  expect(store.get(settingsSectionRequestAtom)).toBeNull();
  await act(async () => root.unmount());
});

test("a request for a tab of the Reading page lands on that tab, also when the page shows another", async () => {
  const { SettingsDialog } = await import("./SettingsDialog");
  const { settingsSectionRequestAtom } = await import("@/state/ui");
  const { initI18n } = await import("@/i18n");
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
  const shown = () => container.ownerDocument.querySelector("[role=tab][aria-selected=true]")?.textContent;

  await act(async () => store.set(settingsSectionRequestAtom, { page: "reading", tab: "page" }));
  expect(shown()).toBe("Page");
  await act(async () => store.set(settingsSectionRequestAtom, { page: "reading", tab: "controls" }));
  expect(shown()).toBe("Controls");
  await act(async () => root.unmount());
  container.remove();
});

test("a page a plugin requests is published as the plugin's doing, not a fresh user click", async () => {
  const { SettingsDialog } = await import("./SettingsDialog");
  const { activeSettingsSectionAtom, settingsSectionRequestAtom, workspaceSourcesAtom } = await import("@/state/ui");
  const { actorCause, causalActor, eventCause } = await import("@/platform/domain-actor");
  const { initI18n } = await import("@/i18n");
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

test("a pinned plugin's page is listed after the core sections and opens at the top level", async () => {
  const { SettingsDialog } = await import("./SettingsDialog");
  const { installedPluginsAtom } = await import("../plugins/state/installed-plugins");
  const { stampEventCause } = await import("@/platform/domain-actor");
  const { initI18n } = await import("@/i18n");
  await initI18n("en");
  dom.window.localStorage.setItem("read-aware-plugins-pinned-settings", JSON.stringify(["tts"]));
  const store = createStore();
  store.set(
    installedPluginsAtom,
    stampEventCause([
      {
        manifest: { id: "tts", name: "Text to Speech", version: "1.0.0", description: "Reads the book aloud." },
        enabled: false,
        builtin: true,
      } as never,
    ]),
  );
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
  const doc = container.ownerDocument;
  const rows = () => [...doc.querySelectorAll("nav button")].map((button) => button.textContent);
  // The account sits with the data it syncs; the pinned page closes the list.
  expect(rows().slice(-4)).toEqual(["Account", "Data & Sync", "About", "Text to Speech"]);

  // Opened from the list it is a top-level page: back returns to the list, not to Plugins.
  await act(async () => [...doc.querySelectorAll<HTMLButtonElement>("nav button")].at(-1)!.click());
  const back = () => doc.querySelector<HTMLButtonElement>("[role=dialog] button")!.getAttribute("aria-label");
  expect(back()).toBe("Settings");

  // Unpinning puts the page back under Plugins, and the list loses it.
  const pin = doc.querySelector<HTMLButtonElement>("button[aria-label='Pin to the Settings menu']")!;
  expect(pin.getAttribute("aria-pressed")).toBe("true");
  await act(async () => pin.click());
  expect(JSON.parse(dom.window.localStorage.getItem("read-aware-plugins-pinned-settings")!)).toEqual([]);
  expect(pin.getAttribute("aria-pressed")).toBe("false");
  expect(back()).toBe("Plugins");
  await act(async () => root.unmount());
  container.remove();
  dom.window.localStorage.removeItem("read-aware-plugins-pinned-settings");
});

test("a page under a section on a phone goes back to the section, onto the row it was entered by", async () => {
  const { SettingsDialog } = await import("./SettingsDialog");
  const { initI18n } = await import("@/i18n");
  await initI18n("en");
  const container = dom.window.document.createElement("div");
  dom.window.document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(
        Provider,
        { store: createStore() },
        createElement(ToastProvider, null, createElement(SettingsDialog, { open: true, onClose() {} })),
      ),
    ),
  );
  const doc = container.ownerDocument;
  const named = (name: string) =>
    [...doc.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => (button.getAttribute("aria-label") ?? button.textContent) === name,
    )!;
  const title = () => doc.querySelector("h1")?.textContent;
  await act(async () => named("Customize").click());
  await act(async () => named("Shelf header").click());
  expect(title()).toBe("Shelf header");

  // The way back is named for the section it leads to.
  await act(async () => named("Customize").click());
  expect(title()).toBe("Customize");
  expect(doc.activeElement?.textContent).toBe("Shelf header");
  await act(async () => root.unmount());
  container.remove();
});

test("a request for the reminders section lands on the page of the plugin that provides reminders", async () => {
  const { SettingsDialog } = await import("./SettingsDialog");
  const { installedPluginsAtom } = await import("../plugins/state/installed-plugins");
  const { settingsSectionRequestAtom } = await import("@/state/ui");
  const { stampEventCause } = await import("@/platform/domain-actor");
  const { initI18n } = await import("@/i18n");
  await initI18n("en");
  const store = createStore();
  const provider = (enabled: boolean) =>
    stampEventCause([
      {
        manifest: {
          id: "reminders",
          name: "Reminders",
          version: "1.0.0",
          description: "Reminders ring on each of your devices.",
          permissions: ["reminders:write", "reminders:manage"],
        },
        enabled,
        builtin: true,
      } as never,
    ]);
  store.set(installedPluginsAtom, provider(true));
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
  const title = () => container.ownerDocument.querySelector("[role=dialog] h1")?.textContent;

  await render(false);
  // What a reminder notification's tap requests when the reminder names no book.
  await act(async () => store.set(settingsSectionRequestAtom, "reminders"));
  await render(true);
  expect(title()).toBe("Reminders");
  expect(store.get(settingsSectionRequestAtom)).toBeNull();

  // With the plugin off, nothing provides reminders: the request shows Plugins.
  await render(false);
  store.set(installedPluginsAtom, provider(false));
  await act(async () => store.set(settingsSectionRequestAtom, "reminders"));
  await render(true);
  expect(title()).toBe("Plugins");
  await act(async () => root.unmount());
  container.remove();
});

test("the link in the app's look leads to the book page's color on a phone, with the page's title focused", async () => {
  const { SettingsDialog } = await import("./SettingsDialog");
  const { initI18n } = await import("@/i18n");
  await initI18n("en");
  const container = dom.window.document.createElement("div");
  dom.window.document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(
        Provider,
        { store: createStore() },
        createElement(ToastProvider, null, createElement(SettingsDialog, { open: true, onClose() {} })),
      ),
    ),
  );
  const doc = container.ownerDocument;
  const named = (name: string) =>
    [...doc.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => (button.getAttribute("aria-label") ?? button.textContent) === name,
    )!;
  await act(async () => named("Appearance").click());
  await act(async () => named("Reading").click());
  expect(doc.querySelector("h1")?.textContent).toBe("Reading");
  expect(doc.activeElement).toBe(doc.querySelector("h1"));
  expect(doc.querySelector("[role=tab][aria-selected=true]")?.textContent).toBe("Page");
  await act(async () => root.unmount());
  container.remove();
});
