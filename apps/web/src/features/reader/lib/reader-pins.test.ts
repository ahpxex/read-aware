import { expect, test } from "bun:test";

if (process.env.READER_PINS_CASE === "1") {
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
  const { readerPinsAtom, readReaderPins, setReaderPinned } = await import("./reader-pins");

  test("nothing is pinned until the reader pins it, and each pin is its own", async () => {
    const store = createStore();
    const unsubscribe = store.sub(readerPinsAtom, () => {});
    expect(store.get(readerPinsAtom)).toEqual({ header: false, left: false, right: false });

    await setReaderPinned("right", true);
    expect(store.get(readerPinsAtom)).toEqual({ header: false, left: false, right: true });
    await setReaderPinned("left", true);
    await setReaderPinned("right", false);
    await setReaderPinned("header", true);
    expect(store.get(readerPinsAtom)).toEqual({ header: true, left: true, right: false });
    expect(JSON.parse(storage.get("read-aware-reader-pins")!)).toEqual({ header: true, left: true, right: false });

    // A reader mounted later starts from storage, not from the module-load seed.
    const fresh = createStore();
    const unsubscribeFresh = fresh.sub(readerPinsAtom, () => {});
    expect(fresh.get(readerPinsAtom)).toEqual({ header: true, left: true, right: false });
    unsubscribeFresh();
    unsubscribe();
  });

  test("a missing or malformed value leaves everything unpinned", () => {
    for (const raw of [null, "", "invalid", "null", "[]", '{"header":"yes","left":"yes","right":1}'])
      expect(readReaderPins(undefined, raw)).toEqual({ header: false, left: false, right: false });
    expect(readReaderPins(undefined, '{"right":true}')).toEqual({ header: false, left: false, right: true });
  });
} else {
  test("isolated reader pins contract", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, READER_PINS_CASE: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("2 pass");
  }, 30_000);
}
