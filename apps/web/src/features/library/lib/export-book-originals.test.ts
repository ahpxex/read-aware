import { afterEach, expect, spyOn, test } from "bun:test";
import * as platform from "../../../platform/book-export";
import * as flow from "./book-export-flow";
import { exportBookOriginals } from "./export-book-originals";

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

test("one book goes through the save dialog, several through a folder, and the receipt says what happened", async () => {
  const one = spyOn(flow, "exportOneBook").mockResolvedValue({
    status: "finished",
    results: [{ status: "exported", bookId: "a" }],
  });
  const many = spyOn(flow, "exportBooksToFolder").mockResolvedValue({ status: "cancelled" });
  spies.push(spyOn(platform, "canExportBookFiles").mockReturnValue(true), one, many);

  expect(await exportBookOriginals(["a"])).toEqual({
    cancelled: false,
    results: [{ status: "exported", bookId: "a" }],
  });
  expect(await exportBookOriginals(["a", "b", "a"])).toEqual({ cancelled: true, results: [] });
  expect(one.mock.calls[0]?.[0]).toBe("a");
  expect(many.mock.calls[0]?.[0]).toEqual(["a", "b"]);
  // The folder dialog gets a real, localized title rather than an i18n key.
  expect(many.mock.calls[0]?.[1]).not.toBe("export.folderDialogTitle");
});

test("a busy export, the browser preview and malformed ids are errors, not empty receipts", async () => {
  const available = spyOn(platform, "canExportBookFiles").mockReturnValue(true);
  spies.push(available, spyOn(flow, "exportOneBook").mockResolvedValue({ status: "busy" }));
  await expect(exportBookOriginals(["a"])).rejects.toMatchObject({ code: "library/export-busy" });
  await expect(exportBookOriginals([])).rejects.toMatchObject({ code: "library/invalid-export" });
  available.mockReturnValue(false);
  await expect(exportBookOriginals(["a"])).rejects.toMatchObject({ code: "ui/unavailable" });
});
