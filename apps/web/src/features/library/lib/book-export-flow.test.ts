import { afterEach, expect, spyOn, test } from "bun:test";
import { AppError } from "@read-aware/core";
import * as platform from "../../../platform/book-export";
import { exportBooksToFolder, exportOneBook } from "./book-export-flow";

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("one export at a time, whoever asks: a second request is busy until the first settles", async () => {
  const dialog = deferred<boolean>();
  const saveOne = spyOn(platform, "exportBookFile").mockImplementation(() => dialog.promise);
  const chooseFolder = spyOn(platform, "chooseExportFolder").mockResolvedValue(null);
  spies.push(saveOne, chooseFolder);

  const first = exportOneBook("a");
  expect(await exportOneBook("b")).toEqual({ status: "busy" });
  expect(await exportBooksToFolder(["b", "c"], "Folder")).toEqual({ status: "busy" });
  expect(chooseFolder).not.toHaveBeenCalled();

  dialog.resolve(true);
  expect(await first).toEqual({ status: "finished", results: [{ status: "exported", bookId: "a" }] });
  // Released once settled, also after a cancelled folder choice.
  expect(await exportBooksToFolder(["b", "c"], "Folder")).toEqual({ status: "cancelled" });
  saveOne.mockResolvedValue(false);
  expect(await exportOneBook("b")).toEqual({ status: "cancelled" });
});

test("a book whose file is not here is unavailable; other failures still reject and release the lock", async () => {
  const saveOne = spyOn(platform, "exportBookFile").mockRejectedValueOnce(
    new AppError("library/content-unavailable", "not on this device"),
  );
  spies.push(saveOne);
  expect(await exportOneBook("a")).toEqual({ status: "finished", results: [{ status: "unavailable", bookId: "a" }] });

  saveOne.mockRejectedValueOnce(new AppError("internal", "disk full"));
  await expect(exportOneBook("a")).rejects.toThrow("disk full");
  saveOne.mockResolvedValueOnce(true);
  expect((await exportOneBook("a")).status).toBe("finished");
});

test("a folder export writes deduplicated books, and an abort after the choice writes nothing", async () => {
  const chooseFolder = spyOn(platform, "chooseExportFolder").mockResolvedValue("grant");
  const writeAll = spyOn(platform, "exportBookFiles").mockResolvedValue({
    cancelled: false,
    results: [{ status: "exported", bookId: "a", fileName: "A.epub" }],
  });
  spies.push(chooseFolder, writeAll);

  let writing = 0;
  const outcome = await exportBooksToFolder(["a", "a", "b"], "Folder", { onWriting: () => (writing += 1) });
  expect(outcome).toEqual({ status: "finished", results: [{ status: "exported", bookId: "a", fileName: "A.epub" }] });
  expect(writeAll).toHaveBeenCalledWith(["a", "b"], "grant");
  expect(writing).toBe(1);

  const controller = new AbortController();
  chooseFolder.mockImplementationOnce(async () => {
    controller.abort();
    return "grant";
  });
  await expect(exportBooksToFolder(["a"], "Folder", { signal: controller.signal })).rejects.toThrow();
  expect(writeAll).toHaveBeenCalledTimes(1);

  // iOS: backing out of the export picker after staging.
  writeAll.mockResolvedValueOnce({ cancelled: true, results: [] });
  expect(await exportBooksToFolder(["a"], "Folder")).toEqual({ status: "cancelled" });
});
