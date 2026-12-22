/**
 * The loader opens its cache once per session, so this needs a session whose
 * first open is refused: a file of its own (each runs in its own process state).
 */
import { afterAll, expect, test } from "bun:test";
import { installFontCache } from "@tests/helpers/font-cache";
import { curatedFacesFor } from "./curated-fonts";
import { localCuratedFontFaceCss } from "./curated-font-loader";

const fonts = installFontCache();
afterAll(fonts.restore);

test("a font cache that failed to open is opened again, not given up on for the session", async () => {
  const weights = [400];
  const faces = curatedFacesFor("lora").filter((face) => face.weight === 400);
  for (const face of faces) fonts.cached.set(face.url, new ArrayBuffer(4));
  fonts.refuseOpens(1);

  // Unreadable this time: the font counts as not downloaded.
  expect(await localCuratedFontFaceCss("lora", weights)).toBeNull();
  // The next ask opens the cache again and finds every face there, offline.
  const css = await localCuratedFontFaceCss("lora", weights);
  expect(css?.match(/@font-face/g)).toHaveLength(faces.length);
  expect(fonts.fetched).toEqual([]);
});
