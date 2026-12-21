import { afterEach, expect, spyOn, test } from "bun:test";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import * as environment from "./environment";
import { chooseExportFolder, exportBookFile, exportBookFiles } from "./book-export";

let native: NativeShell | undefined;
let restore: (() => void) | undefined;
function uninstall() {
  restore?.();
  restore = undefined;
  native?.restore();
  native = undefined;
}
afterEach(uninstall);

type Call = { command: string; args: Record<string, unknown> | undefined };

/** The native shell on Android or not: `answer` replies to each of `commands`. */
function shell(android: boolean, commands: string[], answer: (call: Call) => unknown): NativeShell {
  uninstall();
  const spy = spyOn(environment, "isAndroid").mockReturnValue(android);
  restore = () => spy.mockRestore();
  native = installNativeShell();
  for (const command of commands) native.answer(command, (args: Record<string, unknown>) => answer({ command, args }));
  return native;
}

test("one book and a selection are exported by id; the webview never names a path", async () => {
  const host = shell(false, ["library_export_book", "library_export_books"], ({ command }) =>
    command === "library_export_book"
      ? true
      : { cancelled: false, results: [{ status: "exported", bookId: "a", fileName: "A.epub" }] },
  );
  expect(await exportBookFile("a")).toBe(true);
  const receipt = await exportBookFiles(["a", "b"], "grant");
  expect(receipt.results[0]).toEqual({ status: "exported", bookId: "a", fileName: "A.epub" });
  expect(host.calls).toEqual([
    { command: "library_export_book", args: { bookId: "a" } },
    { command: "library_export_books", args: { bookIds: ["a", "b"], token: "grant" } },
  ]);
});

test("desktop and iOS choose the folder in one native call", async () => {
  const host = shell(false, ["export_choose_folder"], () => "grant");
  expect(await chooseExportFolder("Pick a folder")).toBe("grant");
  expect(host.calls).toEqual([{ command: "export_choose_folder", args: { title: "Pick a folder" } }]);
});

const PICK = ["export_folder_pick_start", "export_folder_pick_poll"];

test("Android polls its parked pick and ignores an earlier pick's outcome", async () => {
  let started = 0;
  let polls = 0;
  const host = shell(true, PICK, ({ command, args }) => {
    if (command === "export_folder_pick_start") {
      started = args?.generation as number;
      return null;
    }
    polls += 1;
    if (polls === 1) return null; // the picker is still open
    if (polls === 2) return { generation: started - 1, status: "picked", token: "stale" };
    return { generation: started, status: "picked", token: "fresh" };
  });
  expect(await chooseExportFolder("ignored on Android")).toBe("fresh");
  expect(host.calls.map((call) => call.command)).toEqual([
    "export_folder_pick_start",
    "export_folder_pick_poll",
    "export_folder_pick_poll",
    "export_folder_pick_poll",
  ]);
});

/** An Android shell whose pick resolves at once with `outcome` for the generation started. */
function androidPick(outcome: Record<string, unknown>) {
  let generation = 0;
  shell(true, PICK, ({ command, args }) => {
    if (command === "export_folder_pick_start") {
      generation = args?.generation as number;
      return null;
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
