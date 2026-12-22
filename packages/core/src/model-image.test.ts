import { expect, test } from "bun:test";
import {
  MODEL_IMAGE_MAX_BYTES,
  MODEL_IMAGES_MAX_BYTES,
  MODEL_IMAGES_MAX_COUNT,
  validateModelImages,
} from "./model-image";

test("model image validation rejects malformed, sparse, foreign-field and aggregate oversized inputs", () => {
  const image = { mimeType: "image/png" as const, data: "AAAA" };
  expect(validateModelImages([image])).toEqual([image]);
  for (const value of [
    null,
    Array(1),
    [undefined],
    [{ ...image, url: "file:///private" }],
    [{ ...image, data: "a===" }],
    Array(5).fill(image),
  ])
    expect(() => validateModelImages(value)).toThrow();
  const large = { ...image, data: "AAAA".repeat(2 * 1024 * 1024) };
  expect(() => validateModelImages([large, large, large])).toThrow();
});

test("the budget is up to four images, 8 MiB each and 16 MiB together, counted in decoded bytes", () => {
  expect([MODEL_IMAGES_MAX_COUNT, MODEL_IMAGE_MAX_BYTES, MODEL_IMAGES_MAX_BYTES]).toEqual([4, 8388608, 16777216]);
  /** An image of exactly `bytes` decoded bytes. */
  const sized = (bytes: number) => ({
    mimeType: "image/png" as const,
    data: Buffer.alloc(bytes).toString("base64"),
  });
  const refused = (images: unknown[]) =>
    expect(() => validateModelImages(images)).toThrow(expect.objectContaining({ code: "ai/image-budget-exceeded" }));
  const small = sized(1);
  expect(validateModelImages([])).toEqual([]);
  expect(validateModelImages([small, small, small, small])).toHaveLength(4);
  refused([small, small, small, small, small]);

  const whole = sized(MODEL_IMAGE_MAX_BYTES);
  expect(validateModelImages([whole, whole])).toHaveLength(2);
  refused([sized(MODEL_IMAGE_MAX_BYTES + 1)]);
  refused([sized(MODEL_IMAGE_MAX_BYTES + 3)]);
  // The padding is not image data: each of 1, 2 and 3 bytes encodes to four characters.
  for (const tail of [1, 2, 3]) {
    expect(validateModelImages([whole, sized(MODEL_IMAGE_MAX_BYTES - tail), sized(tail)])).toHaveLength(3);
    refused([whole, sized(MODEL_IMAGE_MAX_BYTES - tail), sized(tail), small]);
  }
});

test("an image is base64 PNG data and nothing else", () => {
  const invalid = (image: unknown) =>
    expect(() => validateModelImages([image])).toThrow(expect.objectContaining({ code: "ai/invalid-image" }));
  invalid(null);
  invalid("AAAA");
  invalid({ mimeType: "image/jpeg", data: "AAAA" });
  invalid({ mimeType: "image/png", data: 4 });
  invalid({ mimeType: "image/png" });
  for (const data of ["", "AAA", "AA=A", "A A=", "AA-_"])
    expect(() => validateModelImages([{ mimeType: "image/png", data }])).toThrow(
      expect.objectContaining({ code: "ai/image-budget-exceeded" }),
    );
});
