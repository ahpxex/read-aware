import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import * as dialog from "@/platform/native-dialog";
import type { TFunction } from "i18next";
import * as environment from "@/platform/environment";
import {
  BOOK_FILE_ACCEPT,
  BOOK_FILE_EXTENSIONS,
  focusBookPickerNative,
  pickBookFilesNative,
  warmupBookPickerNative,
} from "./pick-book-files";

const t = ((key: string) => key) as unknown as TFunction<"shelf">;
const spies: { mockRestore(): void }[] = [];
let native: NativeShell;

function track<T extends { mockRestore(): void }>(spy: T): T {
  spies.push(spy);
  return spy;
}

beforeEach(() => {
  native = installNativeShell();
});
afterEach(() => {
  while (spies.length > 0) spies.pop()?.mockRestore();
  native.restore();
});

describe("pickBookFilesNative", () => {
  test("macOS invokes book_files_pick once without plugin-dialog or book_file_size", async () => {
    track(spyOn(environment, "isAndroid").mockReturnValue(false));
    track(spyOn(environment, "isMacOS").mockReturnValue(true));
    const openSpy = track(spyOn(dialog, "open").mockResolvedValue(null));
    native.answer("book_files_pick", [
      { path: "/Users/reader/Books/Dune.epub", name: "Dune.epub", size: 4096 },
      { path: "/Users/reader/Books/Notes.pdf", name: "", size: 1024 },
    ]);

    const sources = await pickBookFilesNative(t);

    expect(openSpy).not.toHaveBeenCalled();
    expect(native.calls).toEqual([
      {
        command: "book_files_pick",
        args: { title: "importDialog.title", extensions: [...BOOK_FILE_EXTENSIONS] },
      },
    ]);
    expect(sources).toEqual([
      { kind: "native-path", path: "/Users/reader/Books/Dune.epub", name: "Dune.epub", size: 4096 },
      { kind: "native-path", path: "/Users/reader/Books/Notes.pdf", name: "Notes.pdf", size: 1024 },
    ]);
  });

  test("macOS cancel returns an empty list", async () => {
    track(spyOn(environment, "isAndroid").mockReturnValue(false));
    track(spyOn(environment, "isMacOS").mockReturnValue(true));
    native.answer("book_files_pick", null);

    expect(await pickBookFilesNative(t)).toEqual([]);
  });

  test("non-macOS desktop keeps plugin-dialog and stats picked files", async () => {
    track(spyOn(environment, "isAndroid").mockReturnValue(false));
    track(spyOn(environment, "isMacOS").mockReturnValue(false));
    const openSpy = track(spyOn(dialog, "open").mockResolvedValue(["C:\\Books\\Dune.epub"]));
    native.answer("book_file_size", 2048);

    const sources = await pickBookFilesNative(t);

    expect(openSpy).toHaveBeenCalledWith({
      multiple: true,
      title: "importDialog.title",
      filters: [{ name: "importDialog.filterName", extensions: [...BOOK_FILE_EXTENSIONS] }],
    });
    expect(native.callsTo("book_file_size")).toEqual([{ path: "C:\\Books\\Dune.epub" }]);
    expect(sources).toEqual([{ kind: "native-path", path: "C:\\Books\\Dune.epub", name: "Dune.epub", size: 2048 }]);
  });
});

/**
 * Android parks the picker's result natively and the webview polls it, so a
 * result is never lost across the system picker's activity round-trip and a
 * cancel settles too. (The dialog plugin's response used to vanish there,
 * leaving the import guard locked until the app was killed.)
 */
describe("pickBookFilesNative on Android", () => {
  /**
   * Answers book_pick_start/book_pick_poll; `parked(generation)` scripts each
   * poll, a string thrown being how the bridge fails a poll.
   */
  function androidShell(parked: (generation: number, poll: number) => string | null | { thrown: string }) {
    track(spyOn(environment, "isAndroid").mockReturnValue(true));
    const openSpy = track(spyOn(dialog, "open").mockResolvedValue(null));
    let generation = -1;
    let polls = 0;
    native
      .answer("book_pick_start", (args: { generation: number }) => {
        generation = args.generation;
        return null;
      })
      .answer("book_pick_poll", () => {
        const result = parked(generation, ++polls);
        if (result !== null && typeof result === "object") throw result.thrown;
        return result;
      })
      .answer("book_file_size", 777);
    return { openSpy, calls: () => native.calls.map((call) => call.command) };
  }

  test("a cancelled pick resolves to an empty list", async () => {
    const shell = androidShell((generation) => `${generation}\n`);
    expect(await pickBookFilesNative(t)).toEqual([]);
    expect(shell.openSpy).not.toHaveBeenCalled();
    expect(shell.calls()).toEqual(["book_pick_start", "book_pick_poll"]);
  });

  test("the parked result is collected after empty polls and a stale pick's leftover", async () => {
    const shell = androidShell((generation, poll) => {
      if (poll === 1) return null; // nothing parked yet: the picker is still up
      if (poll === 2) return `${generation - 1}\ncontent://stale/old.epub`; // an abandoned pick's result
      return `${generation}\ncontent://media/42\tDune.epub\t4096\ncontent://media/43`;
    });
    const sources = await pickBookFilesNative(t);
    expect(shell.openSpy).not.toHaveBeenCalled();
    expect(sources).toEqual([
      { kind: "native-path", path: "content://media/42", name: "Dune.epub", size: 4096 },
      // An older shell parks a bare URI: the name falls back to its last segment, the size to a stat.
      { kind: "native-path", path: "content://media/43", name: "43", size: 777 },
    ]);
    expect(native.callsTo("book_file_size")).toEqual([{ path: "content://media/43" }]);
  });

  test("a native picker failure or a failed poll rejects instead of leaving the pick pending", async () => {
    androidShell((generation) => `${generation}\n__ERROR__:no activity`);
    await expect(pickBookFilesNative(t)).rejects.toMatchObject({ code: "ui/unavailable" });
    for (const spy of spies.splice(0)) spy.mockRestore();

    androidShell(() => ({ thrown: "bridge went away" }));
    await expect(pickBookFilesNative(t)).rejects.toMatchObject({
      code: "ipc/unknown",
      command: "book_pick_poll",
      message: "book_pick_poll: bridge went away",
    });
  });
});

describe("focusBookPickerNative", () => {
  test("focuses the active picker on macOS Tauri and ignores IPC errors", async () => {
    track(spyOn(environment, "isMacOS").mockReturnValue(true));
    native.answer("book_picker_focus", null);

    await focusBookPickerNative();
    expect(native.callsTo("book_picker_focus")).toHaveLength(1);

    native.fail("book_picker_focus", "ui/unavailable", "picker closed");
    await expect(focusBookPickerNative()).resolves.toBeUndefined();
  });

  test("does nothing outside macOS Tauri", async () => {
    track(spyOn(environment, "isMacOS").mockReturnValue(false));

    await focusBookPickerNative();
    expect(native.calls).toEqual([]);
  });
});

describe("warmupBookPickerNative", () => {
  test("warms the picker on macOS Tauri and ignores IPC errors", async () => {
    track(spyOn(environment, "isMacOS").mockReturnValue(true));
    native.answer("book_picker_warmup", null);

    await warmupBookPickerNative();
    expect(native.callsTo("book_picker_warmup")).toHaveLength(1);

    native.fail("book_picker_warmup", "ui/unavailable", "warmup skipped");
    await expect(warmupBookPickerNative()).resolves.toBeUndefined();
  });

  test("does nothing outside macOS Tauri", async () => {
    // A browser tab: the shell stays installed only to see that nothing is asked of it.
    track(spyOn(environment, "isTauri").mockReturnValue(false));
    track(spyOn(environment, "isMacOS").mockReturnValue(true));

    await warmupBookPickerNative();
    expect(native.calls).toEqual([]);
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
