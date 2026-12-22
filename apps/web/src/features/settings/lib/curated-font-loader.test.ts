import { afterAll, expect, test } from "bun:test";
import { installFontCache } from "@tests/helpers/font-cache";
import { curatedFacesFor } from "./curated-fonts";
import { ensureCuratedFontFaceCss, localCuratedFontFaceCss } from "./curated-font-loader";

const fonts = installFontCache();
afterAll(fonts.restore);

test("a font is local only when every face it needs is cached on this device", async () => {
  const weights = [400];
  const faces = curatedFacesFor("literata").filter((face) => face.weight === 400);
  expect(faces.length).toBeGreaterThan(1);
  for (const face of faces.slice(1)) fonts.cached.set(face.url, new ArrayBuffer(4));

  // One face missing means a download — which the local path never starts.
  expect(await localCuratedFontFaceCss("literata", weights)).toBeNull();
  expect(fonts.fetched).toEqual([]);

  fonts.cached.set(faces[0].url, new ArrayBuffer(4));
  const css = await localCuratedFontFaceCss("literata", weights);
  expect(css?.match(/@font-face/g)).toHaveLength(faces.length);
  expect(fonts.fetched).toEqual([]);

  // Once built this session, the CSS no longer depends on the cache.
  fonts.cached.clear();
  expect(await localCuratedFontFaceCss("literata", weights)).toBe(css);
  expect(await ensureCuratedFontFaceCss("literata", weights)).toBe(css!);
  expect(fonts.fetched).toEqual([]);
});
