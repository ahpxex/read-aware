/**
 * The font a book is read in, on a phone that has been put away and taken out
 * again. iOS ends parts of WebKit meanwhile (see `reclaimIosAppMemory`), and
 * what is read or restyled after that must still find its font. The book is
 * Chinese, in a font that comes in a hundred parts: reading on needs parts that
 * no page before it did.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { type DeviceApp, expect, test } from "@ahpx/understudy";
import { chooseFont, closeAppearance, expectFontInEveryPageColor, expectTextDrawnIn } from "../appearance";
import { bringIosAppBack, launchReadAwareOnIos, reclaimIosAppMemory, sendIosAppHome } from "../mobile";
import { BOOKS, bookPage, leaveReader, openBook } from "../ui";

const FAMILY = "LXGW WenKai";

describe("the reading font on the iOS simulator", () => {
  let app: DeviceApp;
  beforeAll(async () => {
    app = await launchReadAwareOnIos({ library: [BOOKS.berger.file] });
    await openBook(app, BOOKS.berger.title);
    await readOn();
    // The font a new reader has; the page has come to rest once it is there.
    await expectTextDrawnIn(app, "Inter");
    await chooseFont(app, "霞鹜文楷 LXGW WenKai");
    await closeAppearance(app);
    await expectTextDrawnIn(app, FAMILY);
  });
  afterAll(() => app?.close());

  /** The parts of the font the page's text has called for, by the characters they hold. */
  const partsLoaded = () =>
    bookPage(app)
      .locator("body")
      .evaluate(
        (body, family) =>
          [...body.ownerDocument.fonts]
            .filter((face) => face.family.replaceAll('"', "") === family && face.status !== "unloaded")
            .map((face) => `${face.weight} ${face.unicodeRange}`),
        FAMILY,
      );
  const text = () =>
    bookPage(app)
      .locator("body")
      .evaluate((body) => body.textContent);

  /** Turns pages until another section of the book is open. */
  async function readOn(): Promise<void> {
    const before = await text();
    await expect(async () => {
      await app.keyboard.press("PageDown");
      assert(await text()).not.toBe(before);
    }).toPass({ timeout: 20_000 });
  }

  test("stays through every page color", async () => {
    await expectFontInEveryPageColor(app, FAMILY);
    await closeAppearance(app);
  });

  test("is there for what is read on once the app has been in the background, and in every page color", async () => {
    const before = new Set(await partsLoaded());
    await sendIosAppHome();
    await reclaimIosAppMemory();
    await bringIosAppBack();
    await expectTextDrawnIn(app, FAMILY);
    await readOn();
    await expectTextDrawnIn(app, FAMILY);
    // Otherwise this proves nothing: the new chapter needed parts that were not there yet.
    assert((await partsLoaded()).filter((part) => !before.has(part))).not.toBeEmpty();
    await expectFontInEveryPageColor(app, FAMILY);
    await closeAppearance(app);
  });

  test("is there when the book is opened again", async () => {
    await leaveReader(app);
    await openBook(app, BOOKS.berger.title);
    await expectTextDrawnIn(app, FAMILY);
  });
});
