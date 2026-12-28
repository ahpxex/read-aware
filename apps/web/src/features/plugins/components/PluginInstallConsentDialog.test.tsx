import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { initI18n } from "@/i18n";
import type { PluginBookAccess, PluginManifest, PluginPermission } from "../lib/plugin-types";
import { pluginInstallConsentAtom } from "../state/plugin-store";
import { PluginInstallConsentDialog } from "./PluginInstallConsentDialog";

const books = [
  { id: "first", title: "First" },
  { id: "second", title: "Second" },
];

function manifest(permissions: PluginPermission[]): PluginManifest {
  return { id: "example", name: "Example", version: "1.0.0", schemaVersion: 1, requires: {}, permissions };
}

let dom: JSDOM;
let root: Root;
let saved: Map<string, PropertyDescriptor | undefined>;

beforeEach(async () => {
  dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost", pretendToBeVisual: true });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  await initI18n("en");
  root = createRoot(dom.window.document.getElementById("root")!);
  await act(async () => root.render(<PluginInstallConsentDialog />));
});

afterEach(async () => {
  await act(async () => {
    getDefaultStore().set(pluginInstallConsentAtom, null);
    root.unmount();
  });
  dom.window.close();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

/** Opens the gate for `permissions`, approves it, and returns the grant it resolved with. */
async function approve(
  permissions: PluginPermission[],
  currentGrant: PluginBookAccess,
): Promise<{ asked: boolean; grant: PluginBookAccess | undefined }> {
  let grant: PluginBookAccess | undefined;
  await act(async () => {
    getDefaultStore().set(pluginInstallConsentAtom, {
      manifest: manifest(permissions),
      books,
      currentGrant,
      resolve: (_approved, next) => {
        grant = next;
        getDefaultStore().set(pluginInstallConsentAtom, null);
      },
    });
  });
  const buttons = () => [...dom.window.document.querySelectorAll<HTMLButtonElement>("button")];
  const asked = buttons().some((button) => button.textContent === "All books");
  await act(async () =>
    buttons()
      .find((button) => button.textContent === "Install")!
      .click(),
  );
  return { asked, grant };
}

test("asks for book access when the plugin can reach books on its own", async () => {
  expect(await approve(["library:read"], { mode: "all" })).toEqual({ asked: true, grant: { mode: "all" } });
});

test("does not ask a plugin that cannot reach a book, and installs it with all books", async () => {
  expect(await approve(["ui:themes", "service:network"], { mode: "all" })).toEqual({
    asked: false,
    grant: { mode: "all" },
  });
});

test("an update starts from the grant the plugin already holds", async () => {
  expect(await approve(["library:read"], { mode: "book", bookId: "second" })).toEqual({
    asked: true,
    grant: { mode: "book", bookId: "second" },
  });
});

test("a narrowed grant stays visible and kept even where the question would not be asked", async () => {
  expect(await approve(["ui:themes"], { mode: "current" })).toEqual({ asked: true, grant: { mode: "current" } });
});

test("a choice made the moment the question appears is kept", async () => {
  // Outside `act`, so that the click lands between the commit and its passive effects.
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: false });
  const pressed = Promise.withResolvers<void>();
  const observer = new dom.window.MutationObserver(() => {
    const choice = [...dom.window.document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "One specific book",
    );
    if (!choice) return;
    observer.disconnect();
    choice.click();
    pressed.resolve();
  });
  observer.observe(dom.window.document.body, { childList: true, subtree: true });
  let grant: PluginBookAccess | undefined;
  getDefaultStore().set(pluginInstallConsentAtom, {
    manifest: manifest(["library:read"]),
    books,
    currentGrant: { mode: "all" },
    resolve: (_approved, next) => {
      grant = next;
    },
  });
  await pressed.promise;
  await new Promise((resolve) => setTimeout(resolve, 20));
  [...dom.window.document.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent === "Install")!
    .click();
  expect(grant).toEqual({ mode: "book", bookId: "first" });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
});
