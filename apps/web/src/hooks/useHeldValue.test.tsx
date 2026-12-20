import { afterEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useHeldValue } from "./useHeldValue";

const restore: (() => void)[] = [];
afterEach(() => {
  while (restore.length > 0) restore.pop()?.();
});

function installDom() {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost" });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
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
  return dom;
}

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

test("a quick succession of values holds each one on screen, then lands on the latest", async () => {
  const dom = installDom();
  const root = createRoot(dom.window.document.getElementById("root")!);
  restore.push(() => act(() => root.unmount()));
  function Label({ value }: { value: string }) {
    return <span>{useHeldValue(value, 120)}</span>;
  }
  const text = () => dom.window.document.querySelector("span")?.textContent;
  const render = (value: string) => act(() => root.render(<Label value={value} />));

  await render("Searching");
  // Two changes inside the first value's hold: it stays, and only the latest waits.
  await render("Reading");
  await render("Thinking");
  expect(text()).toBe("Searching");
  await wait(160);
  expect(text()).toBe("Thinking");

  // A change after the hold has passed shows at once.
  await wait(160);
  await render("Done");
  expect(text()).toBe("Done");
});
