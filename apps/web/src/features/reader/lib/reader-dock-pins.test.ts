import { expect, test } from "bun:test";

if (process.env.READER_DOCK_PINS_CASE === "1") {
  // Browser backing (no Tauri): localKV delegates to this storage. The atom reads
  // it when the module loads, so it is in place before the import, in its own process.
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
      key: (index: number) => [...storage.keys()][index] ?? null,
      get length() {
        return storage.size;
      },
    },
  });
  const { createStore } = await import("jotai");
  const { readerDockPinsAtom, readReaderDockPins, setReaderDockPinned } = await import("./reader-dock-pins");

  test("both docks float until a side is pinned, and each side keeps its own pin", async () => {
    const store = createStore();
    const unsubscribe = store.sub(readerDockPinsAtom, () => {});
    expect(store.get(readerDockPinsAtom)).toEqual({ left: false, right: false });

    await setReaderDockPinned("right", true);
    expect(store.get(readerDockPinsAtom)).toEqual({ left: false, right: true });
    await setReaderDockPinned("left", true);
    await setReaderDockPinned("right", false);
    expect(store.get(readerDockPinsAtom)).toEqual({ left: true, right: false });
    expect(JSON.parse(storage.get("read-aware-reader-dock-pins")!)).toEqual({ left: true, right: false });

    // A reader mounted later starts from storage, not from the module-load seed.
    const fresh = createStore();
    const unsubscribeFresh = fresh.sub(readerDockPinsAtom, () => {});
    expect(fresh.get(readerDockPinsAtom)).toEqual({ left: true, right: false });
    unsubscribeFresh();
    unsubscribe();
  });

  test("a missing or malformed value leaves both docks floating", () => {
    for (const raw of [null, "", "invalid", "null", "[]", '{"left":"yes","right":1}'])
      expect(readReaderDockPins(undefined, raw)).toEqual({ left: false, right: false });
    expect(readReaderDockPins(undefined, '{"right":true}')).toEqual({ left: false, right: true });
  });
} else {
  test("isolated reader dock pins contract", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, READER_DOCK_PINS_CASE: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("2 pass");
  }, 30_000);
}
