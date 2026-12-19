import { expect, test } from "bun:test";

// The plugin's settings page is reachable only from the shelf, where no reader
// is mounted, so nothing subscribes to the text-unit mode settings while they
// change. A listener registered on mount missed exactly those writes, and the
// next reader read the derived atom's cached, pre-edit values.
if (process.env.TEXT_UNIT_SETTINGS_CASE === "1") {
  // Browser backing (no Tauri): localKV delegates to this storage, in place
  // before any store module loads, in its own process.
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
  const { getDefaultStore } = await import("jotai");
  const { localKV } = await import("../platform/local-store");
  const { pluginSettingsKey } = await import("../features/plugins/lib/plugin-settings");
  const { registerReaderModeContribution } = await import("../features/plugins/state/plugin-store");
  const { textUnitModeSettingsAtom } = await import("./ui");
  type RegisteredReaderMode = import("../features/plugins/lib/plugin-types").RegisteredReaderMode;

  const text = (value: string) => ({ default: value });
  const mode: RegisteredReaderMode = {
    id: "sentence",
    pluginId: "sentence-reader",
    pluginName: "Sentence Reader",
    key: "sentence-reader:sentence",
    kind: "text-unit-navigator",
    icon: "paragraph",
    units: [{ id: "sentence", label: text("By sentence"), previousLabel: text("Back"), nextLabel: text("On") }],
    defaultUnitId: "sentence",
  } as RegisteredReaderMode;
  registerReaderModeContribution(mode);

  test("a settings change made while no reader is mounted reaches the next reader", async () => {
    const store = getDefaultStore();
    // A reader read the settings once, then unmounted: the value is cached.
    expect(store.get(textUnitModeSettingsAtom)).toMatchObject({ showProgress: true, sessionTimer: true });

    // The plugin's settings page turns the readout chips off.
    await localKV.setItemAsync(
      pluginSettingsKey("sentence-reader"),
      JSON.stringify({ showProgress: false, sessionTimer: false }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The next reader reads the new values, not the cached ones.
    expect(store.get(textUnitModeSettingsAtom)).toMatchObject({ showProgress: false, sessionTimer: false });
  });
} else {
  test("isolated text-unit mode settings contract", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, TEXT_UNIT_SETTINGS_CASE: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("1 pass");
  }, 30_000);
}
