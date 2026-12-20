import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createStore, Provider } from "jotai";
import * as dialog from "../../../platform/native-dialog";
import { ToastProvider } from "@read-aware/ui";
import { initI18n } from "../../../i18n";
import * as environment from "../../../platform/environment";
import * as ipc from "../../../platform/ipc";
import { PluginsPanel } from "./PluginsPanel";

let dom: JSDOM;
let root: Root;
const restore: (() => void)[] = [];

beforeEach(async () => {
  dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost", pretendToBeVisual: true });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    localStorage: dom.window.localStorage,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    restore.push(() => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  await initI18n("en");
  root = createRoot(dom.window.document.getElementById("root")!);
});

afterEach(async () => {
  await act(async () => root.unmount());
  while (restore.length > 0) restore.pop()?.();
  dom.window.close();
});

function track<T extends { mockRestore(): void }>(spy: T): T {
  restore.push(() => spy.mockRestore());
  return spy;
}

async function renderPanel(shell: { mobile: boolean }) {
  track(spyOn(environment, "isTauri").mockReturnValue(true));
  track(spyOn(environment, "isMobileOS").mockReturnValue(shell.mobile));
  await act(async () =>
    root.render(
      <Provider store={createStore()}>
        <ToastProvider>
          <PluginsPanel />
        </ToastProvider>
      </Provider>,
    ),
  );
}

function buttonsNamed(name: string) {
  return [...dom.window.document.querySelectorAll("button")].filter((button) => button.textContent?.includes(name));
}

/**
 * A phone's system picker cannot hand the native side a readable folder, and
 * the zip it hands over is a `content://` URI, not a path. Mobile therefore
 * offers the zip install alone, and stages exactly what the picker returned
 * (the shell resolves the URI like a picked book).
 */
test("on a phone, Install opens the zip picker only and stages the picked content URI", async () => {
  const pick = "content://com.android.providers.downloads.documents/document/31";
  const openSpy = track(spyOn(dialog, "open").mockResolvedValue(pick));
  const invokeSpy = track(
    spyOn(ipc, "invoke").mockImplementation((async (command: string) => {
      if (command === "plugins_stage_zip") throw new Error("stop after staging");
      return [];
    }) as typeof ipc.invoke),
  );
  await renderPanel({ mobile: true });

  expect(dom.window.document.body.textContent).not.toContain("From folder…");
  const install = buttonsNamed("Install plugin…");
  expect(install).toHaveLength(1);
  expect(install[0]!.disabled).toBe(false);

  await act(async () => install[0]!.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

  expect(openSpy).toHaveBeenCalledTimes(1);
  expect(openSpy).toHaveBeenCalledWith({ multiple: false, filters: [{ name: "Plugin archive", extensions: ["zip"] }] });
  expect(openSpy).not.toHaveBeenCalledWith(expect.objectContaining({ directory: true }));
  expect(invokeSpy).toHaveBeenCalledWith("plugins_stage_zip", { zipPath: pick });
});

test("on the desktop, Install offers both the zip and the folder install", async () => {
  track(spyOn(dialog, "open").mockResolvedValue(null));
  track(spyOn(ipc, "invoke").mockResolvedValue([]));
  await renderPanel({ mobile: false });

  expect(buttonsNamed("Install plugin…")).toHaveLength(0);
  const menu = buttonsNamed("Install plugin");
  expect(menu).toHaveLength(1);
  await act(async () => menu[0]!.click());
  expect(dom.window.document.body.textContent).toContain("From zip…");
  expect(dom.window.document.body.textContent).toContain("From folder…");
});
