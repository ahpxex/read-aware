/**
 * The curated fonts' faces in the app, where the shell keeps them
 * (`reading_fonts.rs`): what a page's stylesheet names must outlive WebKit's
 * network process, which a `blob:` URL does not.
 */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { installFontCache } from "@tests/helpers/font-cache";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { curatedFacesFor } from "./curated-fonts";
import { ensureCuratedFontFaceCss, localCuratedFontFaceCss } from "./curated-font-loader";

const kept = new Map<string, number>();
const fonts = installFontCache();
const native: NativeShell = installNativeShell().answer("reading_fonts_stored", () => [...kept.keys()]);
beforeEach(() => {
  fonts.fetched.length = 0;
  native.answer("reading_font_keep", (bytes: ArrayBuffer, headers: Record<string, string>) => {
    kept.set(headers["x-font-key"]!, bytes.byteLength);
    return null;
  });
});
afterAll(() => {
  native.restore();
  fonts.restore();
});

const facesOf = (font: string, weight: number) => curatedFacesFor(font).filter((face) => face.weight === weight);
const addresses = (css: string | null) => [...(css ?? "").matchAll(/url\(([^)]+)\)/g)].map(([, address]) => address!);

test("a downloaded face is kept by the shell and loaded from it, not from a blob URL", async () => {
  const faces = facesOf("literata", 400);
  expect(await localCuratedFontFaceCss("literata", [400])).toBeNull();

  const css = await ensureCuratedFontFaceCss("literata", [400]);
  expect(fonts.fetched.toSorted()).toEqual(faces.map((face) => face.url).toSorted());
  expect(addresses(css).toSorted()).toEqual(
    [...kept.keys()].map((key) => `rablob://localhost/reading-font/${key}`).toSorted(),
  );
  expect(kept.size).toBe(faces.length);
  // One copy on the device, not two.
  expect(fonts.cached.size).toBe(0);
});

test("faces an earlier version left in IndexedDB move to the shell without the network", async () => {
  const faces = facesOf("lora", 400);
  for (const face of faces) fonts.cached.set(face.url, new ArrayBuffer(4));
  const before = kept.size;

  const css = await localCuratedFontFaceCss("lora", [400]);
  expect(addresses(css)).toHaveLength(faces.length);
  for (const address of addresses(css)) expect(address).toStartWith("rablob://localhost/reading-font/");
  expect(kept.size).toBe(before + faces.length);
  expect(fonts.cached.size).toBe(0);
  expect(fonts.fetched).toEqual([]);
});

test("a face the shell cannot keep still shows, and is downloaded again another time", async () => {
  native.fail("reading_font_keep", "font/too-large", "No room");
  const css = await ensureCuratedFontFaceCss("atkinson", [400]);
  expect(addresses(css)).toHaveLength(facesOf("atkinson", 400).length);
  for (const address of addresses(css)) expect(address).toStartWith("blob:");
});
