import { afterAll, beforeAll, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, createElement, Suspense, useState } from "react";
import { createRoot } from "react-dom/client";
import { preloadable } from "./app-surfaces";

const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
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

let mounts = 0;
let bump!: () => void;
function Panel({ label }: { label: string }) {
  const [count, setCount] = useState(() => {
    mounts++;
    return 0;
  });
  bump = () => setCount((value) => value + 1);
  return createElement("p", { id: "panel" }, `${label} ${count}`);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function mount(element: React.ReactElement) {
  const container = dom.window.document.createElement("div");
  const root = createRoot(container);
  let fallbacks = 0;
  const Fallback = () => {
    fallbacks++;
    return createElement("i", { id: "fallback" });
  };
  const render = (child: React.ReactElement) =>
    act(async () => root.render(createElement(Suspense, { fallback: createElement(Fallback) }, child)));
  await render(element);
  return { container, root, render, fallbacks: () => fallbacks };
}

test("a surface whose code is preloaded renders without suspending", async () => {
  mounts = 0;
  const surface = preloadable("Panel", async () => Panel);
  await surface.preload();
  const { container, root, fallbacks } = await mount(createElement(surface.Surface, { label: "ready" }));
  expect(container.querySelector("#panel")?.textContent).toBe("ready 0");
  expect(fallbacks()).toBe(0);
  await act(async () => root.unmount());
});

test("a surface mounted before its code keeps its state when the code arrives", async () => {
  mounts = 0;
  const load = deferred<typeof Panel>();
  const surface = preloadable("Panel", () => load.promise);
  const { container, root, render, fallbacks } = await mount(createElement(surface.Surface, { label: "early" }));
  expect(container.querySelector("#fallback")).not.toBeNull();
  await act(async () => load.resolve(Panel));
  expect(container.querySelector("#panel")?.textContent).toBe("early 0");
  expect(fallbacks()).toBeGreaterThan(0);
  await act(async () => bump());
  // Re-rendered after the code arrived: the same component instance, not a remount.
  await render(createElement(surface.Surface, { label: "later" }));
  expect(container.querySelector("#panel")?.textContent).toBe("later 1");
  expect(mounts).toBe(1);
  await act(async () => root.unmount());
});

test("a failed preload is retried by the next one", async () => {
  let attempts = 0;
  const surface = preloadable("Panel", async () => {
    attempts++;
    if (attempts === 1) throw new Error("offline");
    return Panel;
  });
  await expect(surface.preload()).rejects.toThrow("offline");
  await expect(surface.preload()).resolves.toBe(Panel);
  expect(attempts).toBe(2);
});
