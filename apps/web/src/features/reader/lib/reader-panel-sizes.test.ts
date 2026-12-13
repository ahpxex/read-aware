import { expect, test } from "bun:test";

if (process.env.READER_PANEL_SIZES_CASE === "1") {
  // Browser backing (no Tauri): localKV delegates to this storage. The atoms read it
  // when the module loads, so it is in place before the import, in its own process.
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
  const { committedReaderPanelSizesAtom, readerPanelSizesAtom, updateReaderPanelWidth } = await import(
    "./reader-panel-sizes"
  );

  test("a drag in progress leaves the committed widths alone; release moves both once", async () => {
    const store = createStore();
    const committed: unknown[] = [];
    const unsubscribeLive = store.sub(readerPanelSizesAtom, () => {});
    const unsubscribeCommitted = store.sub(committedReaderPanelSizesAtom, () =>
      committed.push(store.get(committedReaderPanelSizesAtom)),
    );
    expect(store.get(committedReaderPanelSizesAtom)).toEqual({ toc: 288, chat: 352 });
    committed.length = 0; // Mounting re-reads storage once; count only what follows.

    // What useReaderPanelSizes.adjust does on every pointer move.
    for (const chat of [370, 400, 431]) store.set(readerPanelSizesAtom, { toc: 288, chat });
    expect(store.get(readerPanelSizesAtom)).toEqual({ toc: 288, chat: 431 });
    expect(store.get(committedReaderPanelSizesAtom)).toEqual({ toc: 288, chat: 352 });
    expect(committed).toEqual([]);

    // What persist does on release.
    await updateReaderPanelWidth("chat", 431);
    expect(store.get(committedReaderPanelSizesAtom)).toEqual({ toc: 288, chat: 431 });
    expect(store.get(readerPanelSizesAtom)).toEqual({ toc: 288, chat: 431 });
    expect(committed).toEqual([{ toc: 288, chat: 431 }]);

    unsubscribeLive();
    unsubscribeCommitted();
  });

  test("a width set elsewhere (agent, plugin) reaches both atoms", async () => {
    const store = createStore();
    const unsubscribe = store.sub(committedReaderPanelSizesAtom, () => {});
    await updateReaderPanelWidth("toc", 320, undefined, "agent");
    expect(store.get(committedReaderPanelSizesAtom)).toEqual({ toc: 320, chat: 431 });
    // A newly mounted reader starts from storage, not from the module-load seed.
    const fresh = createStore();
    expect(fresh.get(readerPanelSizesAtom)).toEqual({ toc: 288, chat: 352 });
    const unsubscribeFresh = fresh.sub(readerPanelSizesAtom, () => {});
    expect(fresh.get(readerPanelSizesAtom)).toEqual({ toc: 320, chat: 431 });
    unsubscribeFresh();
    unsubscribe();
  });
} else {
  test("isolated reader panel sizes contract", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, READER_PANEL_SIZES_CASE: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("2 pass");
  }, 30_000);
}
