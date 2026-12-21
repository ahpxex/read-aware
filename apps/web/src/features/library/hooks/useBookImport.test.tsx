import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { wait } from "@read-aware/ui/testing";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import * as dialog from "@/platform/native-dialog";
import * as environment from "@/platform/environment";
import { useBookImport } from "./useBookImport";

let app: AppDom;
const restore: (() => void)[] = [];
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(async () => {
  while (restore.length > 0) restore.pop()?.();
  await app.cleanup();
});

function spy<T extends { mockRestore(): void }>(value: T): T {
  restore.push(() => value.mockRestore());
  return value;
}

const settle = (ms: number) => act(() => wait(ms));

/**
 * The import guard allows one native picker at a time. On Android the system
 * picker is a separate activity; when its answer (a cancel especially) went
 * missing, the guard stayed locked and every later Import tap did nothing
 * until the app was killed. The pick must settle on cancel and unlock.
 */
test("on Android, cancelling the picker unlocks Import so the next tap opens the picker again", async () => {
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
  app.native
    .answer("book_pick_start", (args: { generation: number }) => {
      opened += 1;
      generation = args.generation;
      parked = null;
      return null;
    })
    .answer("book_pick_poll", () => {
      const result = parked;
      parked = null;
      return result;
    });

  let importer!: ReturnType<typeof useBookImport>;
  const errors: unknown[] = [];
  function Harness() {
    importer = useBookImport({ reportError: (error) => errors.push(error) });
    return null;
  }
  await app.render(<Harness />);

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
});
