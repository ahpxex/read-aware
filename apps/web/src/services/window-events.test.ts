import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { WINDOW_POLL_INTERVAL_MS, watchWindowEvents, type WindowEventSource } from "./window-events";

/** A native window whose event registrations are recorded, and fail where asked. */
function fakeWindow({ resized = true, focus = true } = {}) {
  const handlers: Array<() => void> = [];
  const unlistened: string[] = [];
  const register = (name: string, works: boolean) => async (handler: () => void) => {
    if (!works) throw new Error(`${name} is not available`);
    handlers.push(handler);
    return () => unlistened.push(name);
  };
  const window: WindowEventSource = {
    onResized: register("resized", resized),
    onFocusChanged: register("focus", focus),
  };
  return { window, handlers, unlistened };
}

const setIntervalSpy = spyOn(globalThis, "setInterval");
const clearIntervalSpy = spyOn(globalThis, "clearInterval");
afterEach(() => {
  setIntervalSpy.mockClear();
  clearIntervalSpy.mockClear();
});
afterAll(() => {
  setIntervalSpy.mockRestore();
  clearIntervalSpy.mockRestore();
});

test("a window that reports its changes is observed by its events, with no poll", async () => {
  const { window, handlers, unlistened } = fakeWindow();
  let changes = 0;
  const unavailable: unknown[] = [];
  const stop = await watchWindowEvents(
    window,
    () => changes++,
    (error) => unavailable.push(error),
  );

  expect(setIntervalSpy).not.toHaveBeenCalled();
  expect(unavailable).toEqual([]);
  for (const handler of handlers) handler();
  expect(changes).toBe(2);

  stop();
  expect(unlistened).toEqual(["resized", "focus"]);
  expect(clearIntervalSpy).not.toHaveBeenCalled();
});

test("only a window whose events cannot be registered is polled, and stopping clears the poll", async () => {
  const { window, unlistened } = fakeWindow({ focus: false });
  let changes = 0;
  const unavailable: unknown[] = [];
  const stop = await watchWindowEvents(
    window,
    () => changes++,
    (error) => unavailable.push(error),
  );

  // The half that did register is released, not left running beside the poll.
  expect(unlistened).toEqual(["resized"]);
  expect(unavailable).toHaveLength(1);
  expect(setIntervalSpy).toHaveBeenCalledTimes(1);
  const [poll, every] = setIntervalSpy.mock.calls[0]!;
  expect(every).toBe(WINDOW_POLL_INTERVAL_MS);
  (poll as () => void)();
  expect(changes).toBe(1);
  const timer = setIntervalSpy.mock.results[0]!.value;

  stop();
  expect(clearIntervalSpy).toHaveBeenCalledWith(timer);
  expect(unlistened).toEqual(["resized"]);
});
