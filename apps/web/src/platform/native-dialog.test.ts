import { afterEach, expect, mock, spyOn, test } from "bun:test";
import * as plugin from "@tauri-apps/plugin-dialog";
import { ask, open } from "./native-dialog";

type StandInsGlobal = { __understudyStandIns?: { answer: (kind: string, request: unknown) => Promise<unknown> } };
const page = globalThis as unknown as StandInsGlobal;

afterEach(() => {
  delete page.__understudyStandIns;
  mock.restore();
});

test("without stand-ins the plugin's dialogs open", async () => {
  const openNative = spyOn(plugin, "open").mockResolvedValue(["/a.epub"]);
  const askNative = spyOn(plugin, "ask").mockResolvedValue(true);
  expect(await open({ multiple: true })).toEqual(["/a.epub"]);
  expect(await ask("Open it?", { okLabel: "Open" })).toBe(true);
  expect(openNative).toHaveBeenCalledWith({ multiple: true });
  expect(askNative).toHaveBeenCalledWith("Open it?", { okLabel: "Open" });
});

test("in an isolated instance the test's answer replaces the native panel", async () => {
  const openNative = spyOn(plugin, "open");
  const askNative = spyOn(plugin, "ask");
  const answers: Record<string, unknown[]> = {
    "dialog.open": [["/books/a.epub", "/books/b.epub"], ["/fonts/f.otf"], null],
    "dialog.message": [true],
  };
  const answer = mock(async (kind: string, _request: unknown) => answers[kind]!.shift());
  page.__understudyStandIns = { answer };

  const filters = [{ name: "Books", extensions: ["epub"] }];
  expect(await open({ title: "Import", multiple: true, filters })).toEqual(["/books/a.epub", "/books/b.epub"]);
  expect(await open({ multiple: false })).toBe("/fonts/f.otf");
  expect(await open({ directory: true })).toBeNull();
  expect(await ask("Open Book.epub?", { title: "Open", okLabel: "Open", cancelLabel: "Cancel" })).toBe(true);

  expect(answer.mock.calls).toEqual([
    ["dialog.open", { title: "Import", directory: false, multiple: true, filters, defaultPath: undefined }],
    ["dialog.open", { title: undefined, directory: false, multiple: false, filters: [], defaultPath: undefined }],
    ["dialog.open", { title: undefined, directory: true, multiple: false, filters: [], defaultPath: undefined }],
    ["dialog.message", { title: "Open", message: "Open Book.epub?", kind: "info", buttons: ["Open", "Cancel"] }],
  ]);
  expect(openNative).not.toHaveBeenCalled();
  expect(askNative).not.toHaveBeenCalled();
});

test("a stand-in that fails rejects with its code", async () => {
  page.__understudyStandIns = {
    answer: async () => {
      throw { code: "understudy/stand-in-unanswered", message: "No answer for the dialog.open stand-in" };
    },
  };
  await expect(open({})).rejects.toMatchObject({
    code: "understudy/stand-in-unanswered",
    message: "dialog.open stand-in: No answer for the dialog.open stand-in",
  });
});
