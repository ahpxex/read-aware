import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { CHAPTER_DIGEST_VERSION } from "@read-aware/core";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import * as source from "@/domain/book-digest";
import { createBookMemoryPort } from "./book-memory-port";

let native: NativeShell;
const restores: (() => void)[] = [];
beforeEach(() => {
  native = installNativeShell();
});
afterEach(() => {
  for (const restore of restores.splice(0).reverse()) restore();
  native.restore();
});
function own<T extends { mockRestore(): void }>(spy: T): T {
  restores.push(() => spy.mockRestore());
  return spy;
}
const row = (contentVersion?: string) => ({
  bookId: "b",
  chapterIndex: 0,
  chapterHref: "chapter",
  contentVersion,
  summary: "Earlier edition",
  charactersJson: "[]",
  relationsJson: "[]",
  digestVersion: CHAPTER_DIGEST_VERSION,
});

test("production book memory reads exclude old, unversioned and outdated-format sources before graph/prompt consumers", async () => {
  own(spyOn(source, "getDigestContentVersion").mockResolvedValue("sha256:current"));
  native.answer("chapter_digests_list", [
    row("sha256:old"),
    { ...row(), chapterIndex: 1 },
    { ...row("sha256:current"), chapterIndex: 2 },
    { ...row("sha256:current"), chapterIndex: 3, digestVersion: CHAPTER_DIGEST_VERSION - 1 },
  ]);
  const result = await createBookMemoryPort().listDigests("b");
  expect(result.map((item) => item.chapterIndex)).toEqual([2]);
  expect(native.callsTo("chapter_digests_list")).toEqual([{ bookId: "b", contentVersion: "sha256:current" }]);
});

test("source replacement during the native read rejects the whole graph result", async () => {
  own(spyOn(source, "getDigestContentVersion").mockResolvedValueOnce("sha256:old").mockResolvedValueOnce("sha256:new"));
  native.answer("chapter_digests_list", [row("sha256:old")]);
  await expect(createBookMemoryPort().listDigests("b")).rejects.toMatchObject({ code: "memory/conflict" });
});
