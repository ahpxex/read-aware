import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as dialog from "@tauri-apps/plugin-dialog";
import type { TFunction } from "i18next";
import * as environment from "../../../platform/environment";
import * as ipc from "../../../platform/ipc";
import {
  BOOK_FILE_ACCEPT,
  BOOK_FILE_EXTENSIONS,
  focusBookPickerNative,
  pickBookFilesNative,
  warmupBookPickerNative,
} from "./pick-book-files";

const t = ((key: string) => key) as unknown as TFunction<"shelf">;
const spies: { mockRestore(): void }[] = [];

function track<T extends { mockRestore(): void }>(spy: T): T {
  spies.push(spy);
  return spy;
}

afterEach(() => {
  while (spies.length > 0) spies.pop()?.mockRestore();
});

describe("pickBookFilesNative", () => {
  test("macOS invokes book_files_pick once without plugin-dialog or book_file_size", async () => {
    track(spyOn(environment, "isAndroid").mockReturnValue(false));
    track(spyOn(environment, "isMacOS").mockReturnValue(true));
    const openSpy = track(spyOn(dialog, "open").mockResolvedValue(null));
    const invokeSpy = track(
      spyOn(ipc, "invoke").mockResolvedValue([
        { path: "/Users/reader/Books/Dune.epub", name: "Dune.epub", size: 4096 },
        { path: "/Users/reader/Books/Notes.pdf", name: "", size: 1024 },
      ]),
    );

    const sources = await pickBookFilesNative(t);

    expect(openSpy).not.toHaveBeenCalled();
    expect(invokeSpy).toHaveBeenCalledTimes(1);
    expect(invokeSpy).toHaveBeenCalledWith("book_files_pick", {
      title: "importDialog.title",
      extensions: [...BOOK_FILE_EXTENSIONS],
    });
    expect(sources).toEqual([
      { kind: "native-path", path: "/Users/reader/Books/Dune.epub", name: "Dune.epub", size: 4096 },
      { kind: "native-path", path: "/Users/reader/Books/Notes.pdf", name: "Notes.pdf", size: 1024 },
    ]);
  });

  test("macOS cancel returns an empty list", async () => {
    track(spyOn(environment, "isAndroid").mockReturnValue(false));
    track(spyOn(environment, "isMacOS").mockReturnValue(true));
    track(spyOn(ipc, "invoke").mockResolvedValue(null));

    expect(await pickBookFilesNative(t)).toEqual([]);
  });

  test("non-macOS desktop keeps plugin-dialog and stats picked files", async () => {
    track(spyOn(environment, "isAndroid").mockReturnValue(false));
    track(spyOn(environment, "isMacOS").mockReturnValue(false));
    const openSpy = track(spyOn(dialog, "open").mockResolvedValue(["C:\\Books\\Dune.epub"]));
    const invokeSpy = track(spyOn(ipc, "invoke").mockResolvedValue(2048));

    const sources = await pickBookFilesNative(t);

    expect(openSpy).toHaveBeenCalledWith({
      multiple: true,
      title: "importDialog.title",
      filters: [{ name: "importDialog.filterName", extensions: [...BOOK_FILE_EXTENSIONS] }],
    });
    expect(invokeSpy).toHaveBeenCalledWith("book_file_size", { path: "C:\\Books\\Dune.epub" });
    expect(sources).toEqual([{ kind: "native-path", path: "C:\\Books\\Dune.epub", name: "Dune.epub", size: 2048 }]);
  });
});

describe("focusBookPickerNative", () => {
  test("focuses the active picker on macOS Tauri and ignores IPC errors", async () => {
    track(spyOn(environment, "isTauri").mockReturnValue(true));
    track(spyOn(environment, "isMacOS").mockReturnValue(true));
    const invokeSpy = track(spyOn(ipc, "invoke").mockResolvedValue(undefined));

    await focusBookPickerNative();
    expect(invokeSpy).toHaveBeenCalledWith("book_picker_focus");

    invokeSpy.mockRejectedValueOnce(new Error("picker closed"));
    await expect(focusBookPickerNative()).resolves.toBeUndefined();
  });

  test("does nothing outside macOS Tauri", async () => {
    track(spyOn(environment, "isTauri").mockReturnValue(true));
    track(spyOn(environment, "isMacOS").mockReturnValue(false));
    const invokeSpy = track(spyOn(ipc, "invoke").mockResolvedValue(undefined));

    await focusBookPickerNative();
    expect(invokeSpy).not.toHaveBeenCalled();
  });
});

describe("warmupBookPickerNative", () => {
  test("warms the picker on macOS Tauri and ignores IPC errors", async () => {
    track(spyOn(environment, "isTauri").mockReturnValue(true));
    track(spyOn(environment, "isMacOS").mockReturnValue(true));
    const invokeSpy = track(spyOn(ipc, "invoke").mockResolvedValue(undefined));

    await warmupBookPickerNative();
    expect(invokeSpy).toHaveBeenCalledWith("book_picker_warmup");

    invokeSpy.mockRejectedValueOnce(new Error("warmup skipped"));
    await expect(warmupBookPickerNative()).resolves.toBeUndefined();
  });

  test("does nothing outside macOS Tauri", async () => {
    track(spyOn(environment, "isTauri").mockReturnValue(false));
    track(spyOn(environment, "isMacOS").mockReturnValue(true));
    const invokeSpy = track(spyOn(ipc, "invoke").mockResolvedValue(undefined));

    await warmupBookPickerNative();
    expect(invokeSpy).not.toHaveBeenCalled();
  });
});

describe("book file types", () => {
  // Every type the OS may hand the app (tauri.conf.json's file associations,
  // the source the desktop and mobile registrations are generated from) must
  // also be selectable in the app's own pickers: the Android picker missing
  // TXT read as "Android can't import TXT" (62da7081).
  test("the pickers offer every associated book extension", async () => {
    const config = (await Bun.file(
      new URL("../../../../../desktop/src-tauri/tauri.conf.json", import.meta.url),
    ).json()) as { bundle: { fileAssociations: { ext: string[] }[] } };
    const accept = BOOK_FILE_ACCEPT.split(",");
    for (const ext of config.bundle.fileAssociations.flatMap((association) => association.ext)) {
      expect(BOOK_FILE_EXTENSIONS as readonly string[]).toContain(ext);
      expect(accept).toContain(`.${ext}`);
    }
  });
});
