import { expect, spyOn, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";
import * as dialog from "./native-dialog";
import * as environment from "./environment";
import { initI18n } from "../i18n";
import { openAssociatedResource } from "./resource-external";

test("associated dispatch follows host confirmation, rechecks cancellation and keeps actual late outcomes", async () => {
  const native = installNativeShell();
  const mobile = spyOn(environment, "isMobileOS").mockReturnValue(false);
  const ask = spyOn(dialog, "ask").mockResolvedValue(false);
  const opens = () => native.callsTo("resource_open_associated");
  try {
    await initI18n("en");
    expect(await openAssociatedResource("native-id", "Private Book.epub")).toBe(false);
    expect(opens()).toEqual([]);
    expect(String(ask.mock.calls[0]![0])).toContain("Private Book.epub");
    const abort = new AbortController();
    ask.mockImplementation(async () => {
      abort.abort(Error("closed"));
      return true;
    });
    await expect(openAssociatedResource("native-id", "Book.epub", abort.signal)).rejects.toThrow("closed");
    expect(opens()).toEqual([]);
    ask.mockResolvedValue(true);
    await expect(
      openAssociatedResource("native-id", "Book.epub", undefined, () => {
        throw Error("retired");
      }),
    ).rejects.toThrow("retired");
    expect(opens()).toEqual([]);
    const late = new AbortController();
    native.answer("resource_open_associated", () => {
      late.abort();
      return null;
    });
    expect(await openAssociatedResource("native-id", "Book.epub", late.signal)).toBe(true);
    expect(opens()).toEqual([{ id: "native-id", filename: "Book.epub" }]);
    native.fail("resource_open_associated", "ui/unavailable", "System file association failed: association missing");
    await expect(openAssociatedResource("native-id", "Book.epub")).rejects.toMatchObject({ code: "ui/unavailable" });
  } finally {
    ask.mockRestore();
    mobile.mockRestore();
    native.restore();
  }
});
