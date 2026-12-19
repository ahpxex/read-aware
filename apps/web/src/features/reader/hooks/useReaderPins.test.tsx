import { expect, spyOn, test } from "bun:test";

if (process.env.READER_PIN_TOGGLE_CASE === "1") {
  // Browser backing (no Tauri): localKV delegates to this storage. The pins atom
  // reads it when its module loads, so it is in place before the import, in
  // its own process.
  const storage = new Map<string, string>();
  const order: string[] = [];
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key === "read-aware-reader-pins") order.push(`pins ${value}`);
        storage.set(key, value);
      },
      removeItem: (key: string) => void storage.delete(key),
      key: (index: number) => [...storage.keys()][index] ?? null,
      get length() {
        return storage.size;
      },
    },
  });
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
  Object.defineProperty(dom.window, "matchMedia", {
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ToastProvider } = await import("@read-aware/ui");
  const { readingRuntime } = await import("../../../domain/reading-runtime");
  const { useReaderPins } = await import("./useReaderPins");
  type Pins = ReturnType<typeof useReaderPins>;

  const setControls = spyOn(readingRuntime, "setControls").mockImplementation(async (visible) => {
    // The reveal settles a turn later, as the runtime's command does: a pin
    // written before it lands would be ordered before it here.
    await new Promise((resolve) => setTimeout(resolve, 0));
    order.push(`controls ${visible}`);
    return undefined as never;
  });

  let pins!: Pins;
  function Harness({ controlsVisible }: { controlsVisible: boolean }) {
    pins = useReaderPins("book-1", controlsVisible);
    return null;
  }
  const root = createRoot(dom.window.document.getElementById("root")!);
  const render = (controlsVisible: boolean) =>
    act(async () => root.render(createElement(ToastProvider, null, createElement(Harness, { controlsVisible }))));
  const toggle = (target: "header" | "left" | "right") =>
    act(async () => {
      pins.togglePin(target);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

  test("pinning never touches the chrome, whether it shows or not", async () => {
    await render(false);
    await toggle("right");
    await toggle("header");
    expect(setControls).not.toHaveBeenCalled();
    expect(pins.pins).toEqual({ header: true, left: false, right: true });
  });

  // An unpinned dock floats and shows only with the chrome; unpinning it
  // while the chrome is hidden must not make it vanish under the pointer.
  test("unpinning while the chrome is hidden brings the chrome back first, then unpins", async () => {
    order.length = 0;
    await toggle("right");
    expect(setControls).toHaveBeenCalledTimes(1);
    expect(setControls.mock.calls[0]?.[0]).toBe(true);
    expect(setControls.mock.calls[0]?.[2]).toEqual({ bookId: "book-1" });
    expect(order).toEqual(["controls true", `pins ${JSON.stringify({ header: true, left: false, right: false })}`]);
    expect(pins.pins.right).toBe(false);
  });

  test("unpinning while the chrome shows leaves the chrome alone", async () => {
    setControls.mockClear();
    await render(true);
    await toggle("header");
    expect(setControls).not.toHaveBeenCalled();
    expect(pins.pins).toEqual({ header: false, left: false, right: false });
  });

  test("a failed reveal still unpins", async () => {
    await render(false);
    await toggle("left");
    setControls.mockImplementationOnce(async () => {
      throw new Error("no session");
    });
    await toggle("left");
    expect(pins.pins.left).toBe(false);
    await act(async () => root.unmount());
  });
} else {
  test("isolated reader pin toggle contract", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, READER_PIN_TOGGLE_CASE: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("4 pass");
  }, 30_000);
}
