import { afterEach, expect, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import * as dialog from "../../../platform/native-dialog";
import { ToastProvider } from "@read-aware/ui";
import * as environment from "../../../platform/environment";
import * as ipc from "../../../platform/ipc";
import { initI18n } from "../../../i18n";
import { useBookImport } from "./useBookImport";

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
    localStorage: dom.window.localStorage,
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

function spy<T extends { mockRestore(): void }>(value: T): T {
  restore.push(() => value.mockRestore());
  return value;
}

const settle = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/**
 * The import guard allows one native picker at a time. On Android the system
 * picker is a separate activity; when its answer (a cancel especially) went
 * missing, the guard stayed locked and every later Import tap did nothing
 * until the app was killed. The pick must settle on cancel and unlock.
 */
test("on Android, cancelling the picker unlocks Import so the next tap opens the picker again", async () => {
  const dom = installDom();
  await initI18n("en");
  spy(spyOn(environment, "isTauri").mockReturnValue(true));
  spy(spyOn(environment, "isAndroid").mockReturnValue(true));
  spy(spyOn(environment, "isMacOS").mockReturnValue(false));
  let opened = 0;
  // The dialog plugin's Android response is the channel that got lost: it never answers here.
  spy(
    spyOn(dialog, "open").mockImplementation(() => {
      opened += 1;
      return new Promise<never>(() => {});
    }),
  );
  let generation = -1;
  let parked: string | null = null;
  spy(
    spyOn(ipc, "invoke").mockImplementation((async (command: string, args?: { generation?: number }) => {
      if (command === "book_pick_start") {
        opened += 1;
        generation = args!.generation!;
        parked = null;
        return undefined;
      }
      if (command === "book_pick_poll") {
        const result = parked;
        parked = null;
        return result;
      }
      throw new Error(`unexpected command ${command}`);
    }) as typeof ipc.invoke),
  );

  let importer!: ReturnType<typeof useBookImport>;
  const errors: unknown[] = [];
  function Harness() {
    importer = useBookImport({ reportError: (error) => errors.push(error) });
    return null;
  }
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    await act(async () => {
      root.render(
        <ToastProvider>
          <Harness />
        </ToastProvider>,
      );
    });

    await act(async () => importer.openImportPicker());
    await settle(0);
    expect(opened).toBe(1);

    // A second tap while the picker is up does not open another one.
    await act(async () => importer.openImportPicker());
    await settle(400);
    expect(opened).toBe(1);

    // The user backs out of the system picker: MainActivity parks an empty result.
    parked = `${generation}\n`;
    await settle(700);

    await act(async () => importer.openImportPicker());
    await settle(0);
    expect(opened).toBe(2);
    expect(errors).toEqual([]);

    // Leave no pick polling behind this test.
    parked = `${generation}\n`;
    await settle(700);
  } finally {
    await act(async () => root.unmount());
  }
});
