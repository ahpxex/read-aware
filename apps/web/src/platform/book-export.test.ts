import { afterEach, expect, spyOn, test } from "bun:test";
import * as environment from "./environment";
import { chooseExportFolder, exportBookFile, exportBookFiles } from "./book-export";

const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
  if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

type Call = { command: string; args: Record<string, unknown> | undefined };

/** A fake shell: `answer` replies to each command; every call is recorded. */
function shell(android: boolean, answer: (call: Call) => unknown): Call[] {
  const spy = spyOn(environment, "isAndroid").mockReturnValue(android);
  restore = () => spy.mockRestore();
  const calls: Call[] = [];
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        async invoke(command: string, args?: Record<string, unknown>) {
          const call = { command, args };
          calls.push(call);
          return answer(call);
        },
      },
    },
  });
  return calls;
}

test("one book and a selection are exported by id; the webview never names a path", async () => {
  const calls = shell(false, ({ command }) =>
    command === "library_export_book"
      ? true
      : { cancelled: false, results: [{ status: "exported", bookId: "a", fileName: "A.epub" }] },
  );
  expect(await exportBookFile("a")).toBe(true);
  const receipt = await exportBookFiles(["a", "b"], "grant");
  expect(receipt.results[0]).toEqual({ status: "exported", bookId: "a", fileName: "A.epub" });
  expect(calls).toEqual([
    { command: "library_export_book", args: { bookId: "a" } },
    { command: "library_export_books", args: { bookIds: ["a", "b"], token: "grant" } },
  ]);
});

test("desktop and iOS choose the folder in one native call", async () => {
  const calls = shell(false, () => "grant");
  expect(await chooseExportFolder("Pick a folder")).toBe("grant");
  expect(calls).toEqual([{ command: "export_choose_folder", args: { title: "Pick a folder" } }]);
});

test("Android polls its parked pick and ignores an earlier pick's outcome", async () => {
  let started = 0;
  let polls = 0;
  const calls = shell(true, ({ command, args }) => {
    if (command === "export_folder_pick_start") {
      started = args?.generation as number;
      return undefined;
    }
    polls += 1;
    if (polls === 1) return null; // the picker is still open
    if (polls === 2) return { generation: started - 1, status: "picked", token: "stale" };
    return { generation: started, status: "picked", token: "fresh" };
  });
  expect(await chooseExportFolder("ignored on Android")).toBe("fresh");
  expect(calls.map((call) => call.command)).toEqual([
    "export_folder_pick_start",
    "export_folder_pick_poll",
    "export_folder_pick_poll",
    "export_folder_pick_poll",
  ]);
});

/** An Android shell whose pick resolves at once with `outcome` for the generation started. */
function androidPick(outcome: Record<string, unknown>) {
  let generation = 0;
  shell(true, ({ command, args }) => {
    if (command === "export_folder_pick_start") {
      generation = args?.generation as number;
      return undefined;
    }
    return { generation, ...outcome };
  });
}

test("an Android cancel is null and a native failure rejects", async () => {
  androidPick({ status: "cancelled" });
  expect(await chooseExportFolder("t")).toBeNull();
  androidPick({ status: "error", error: "no activity" });
  await expect(chooseExportFolder("t")).rejects.toThrow("no activity");
});
