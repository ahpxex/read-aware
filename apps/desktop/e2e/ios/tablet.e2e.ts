/**
 * What an iPad does that no phone and no computer does: the wide layout of a
 * computer with a phone's keyboard, which takes the bottom of the page. It
 * needs a tablet's simulator:
 *
 *   READAWARE_E2E_IOS_DEVICE="iPad Pro 13-inch (M4)" bun run test:e2e:ios tablet
 */
import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { type DeviceApp, expect } from "@ahpx/understudy";
import { launchReadAwareOnIos, tapIosScreen } from "../mobile";
import { BOOKS, goTo, goToChapter3, highlightListed, leaveReader, openBook, selectPassage } from "../ui";

const PASSAGE = "If it stinks, change it.";

describe.skipIf(!process.env.READAWARE_E2E_IOS_DEVICE?.startsWith("iPad"))("the iPad", () => {
  let app: DeviceApp;
  beforeAll(async () => {
    app = await launchReadAwareOnIos({ screenKeyboard: true, library: [BOOKS.refactoring.file] });
  });
  afterAll(() => app?.close());

  test("a note is written above the keyboard its card brings up, and stays open as that lays the page out again", async () => {
    const height = () => app.evaluate(() => window.innerHeight);
    const full = await height();
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    await selectPassage(app, /^“If it stinks, change it\.”/, PASSAGE);
    await app.getByRole("button", { name: "Add a note" }).click();

    const card = app.getByRole("group", { name: "Notes on this passage" });
    const field = card.getByRole("textbox", { name: "Your note" });
    // The driver's click brings up no keyboard: a touch on the field does.
    const at = await field.boundingBox();
    if (!at) throw new Error("The note's field is not on the page");
    await tapIosScreen({ x: at.x + at.width / 2, y: at.y + at.height / 2 });
    await expect(async () => assert(await height()).toBeLessThan(full - 150)).toPass();
    // The book is laid out again within a moment of the keyboard: the card outlasts it.
    await Bun.sleep(1_500);
    await expect(field).toBeFocused();
    const box = await card.boundingBox();
    assert((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(await height());
    // The passage may have moved to another page: the card says which words it is about.
    await expect(card.getByText(/If it stinks, change it\./)).toBeVisible();

    await field.fill("Smells tell when.");
    await card.getByRole("button", { name: "Done" }).click();
    await expect(card).toHaveCount(0);
    await expect(async () => assert(await height()).toBe(full)).toPass();
    await leaveReader(app);
    await goTo(app, "Notes");
    await expect(highlightListed(app, PASSAGE)).toBeVisible();
    await expect(app.getByText("Smells tell when.")).toBeVisible();
  });
});
