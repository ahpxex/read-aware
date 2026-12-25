import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import * as environment from "@/platform/environment";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { useBookPickerWarmup } from "./useBookPickerWarmup";

let dom: JSDOM;
let root: Root;
let native: NativeShell;
let restore: (() => void)[];

function Harness({ enabled }: { enabled: boolean }) {
  useBookPickerWarmup(enabled);
  return null;
}
const render = (enabled: boolean) =>
  act(async () =>
    root.render(
      <StrictMode>
        <Harness enabled={enabled} />
      </StrictMode>,
    ),
  );
const advance = (ms: number) =>
  act(async () => {
    jest.advanceTimersByTime(ms);
  });
const input = (type: string) => dom.window.dispatchEvent(new dom.window.Event(type));
const warmups = () => native.callsTo("book_picker_warmup").length;

beforeEach(() => {
  jest.useFakeTimers();
  dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
  restore = Object.entries({
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  }).map(([key, value]) => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    return () => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else Reflect.deleteProperty(globalThis, key);
    };
  });
  const mac = spyOn(environment, "isMacOS").mockReturnValue(true);
  native = installNativeShell();
  native.answer("book_picker_warmup", null);
  // The timers of the page are the faked ones.
  dom.window.setTimeout = ((task: () => void, ms: number) => setTimeout(task, ms)) as never;
  dom.window.clearTimeout = ((id: never) => clearTimeout(id)) as never;
  restore.unshift(
    () => native.restore(),
    () => mac.mockRestore(),
  );
  root = createRoot(dom.window.document.getElementById("root")!);
});

afterEach(async () => {
  await act(async () => root.unmount());
  for (const undo of restore) undo();
  dom.window.close();
  jest.useRealTimers();
});

test("the file panel is made ready once, when nobody has touched the shelf for a while", async () => {
  await render(true);
  // A hand on the pointer, the wheel or the keys puts it off each time.
  for (const type of ["pointermove", "wheel", "keydown", "pointerdown"]) {
    await advance(2000);
    input(type);
  }
  await advance(2000);
  expect(warmups()).toBe(0);
  await advance(1000);
  expect(warmups()).toBe(1);
  input("pointermove");
  await advance(10_000);
  await render(false);
  await render(true);
  await advance(10_000);
  expect(warmups()).toBe(1);
});

test("the file panel waits while a book is being read", async () => {
  await render(true);
  await advance(2000);
  await render(false);
  await advance(60_000);
  expect(warmups()).toBe(0);
  await render(true);
  await advance(3000);
  expect(warmups()).toBe(1);
});
