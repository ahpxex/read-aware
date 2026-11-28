import { expect, test } from "bun:test";
import { bookIdFromBlobKey } from "./useBlobBookTitle";

test("a blob key names its book: file, file cover, or a chosen cover image", () => {
  const id = "6920915e-192d-4f22-9b3f-9b409aff80dc";
  expect(bookIdFromBlobKey(`bookfile:${id}`)).toBe(id);
  expect(bookIdFromBlobKey(`cover:${id}`)).toBe(id);
  expect(bookIdFromBlobKey(`cover:${id}:${"0a".repeat(32)}`)).toBe(id);
  expect(bookIdFromBlobKey("userfont:x")).toBeNull();
  expect(bookIdFromBlobKey(null)).toBeNull();
});
