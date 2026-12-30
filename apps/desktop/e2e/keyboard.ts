/**
 * The end-to-end tests of a phone's on-screen keyboard: what is being typed
 * into stays in sight above it, and so does the rest of the page's frame. Both
 * phones run them: e2e/ios and e2e/android call `keyboardSuite` with their
 * phone.
 *
 * The driver's clicks bring up no keyboard, so a field is tapped by a touch on
 * the device. Nor can the page tell what the system draws over it, the keyboard
 * itself or a bar on top of it: `expectUncovered` paints an element and looks for
 * it in a picture of the screen.
 */
import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { type DeviceApp, expect, type Locator } from "@ahpx/understudy";
import { readPng } from "./images";
import type { MobileLaunchOptions } from "./mobile";
import {
  BOOKS,
  closeSettings,
  goTo,
  goToChapter3,
  openBook,
  openPhoneSettingsPage,
  selectPassage,
  showReaderControls,
} from "./ui";

export interface KeyboardPhone {
  name: string;
  launch: (options?: MobileLaunchOptions) => Promise<DeviceApp>;
  /** Touches the screen at a point in the page's CSS pixels. */
  tap: (point: { x: number; y: number; scale: number }) => Promise<void>;
  /** Puts the keyboard away as this phone's owner does, with a chat open. */
  putAway: (app: DeviceApp) => Promise<void>;
}

const PAINT = [255, 0, 255] as const;

/** Checks that the whole height of an element can be seen on the device's screen. */
async function expectUncovered(app: DeviceApp, element: Locator, what: string): Promise<void> {
  await element.evaluate((node) => {
    const { style } = node as HTMLElement;
    style.setProperty("transition", "none", "important");
    style.setProperty("background", "rgb(255 0 255)", "important");
    // The fill color is a placeholder's too, which has a color of its own.
    for (const text of ["color", "caret-color", "-webkit-text-fill-color"])
      style.setProperty(text, "transparent", "important");
  });
  try {
    await expect(async () => {
      const box = await element.boundingBox();
      if (!box) throw new Error(`${what} has no box`);
      const page = await app.evaluate(() => ({ width: window.innerWidth }));
      const screen = readPng(await app.screenshot());
      const scale = screen.width / page.width;
      const hidden: string[] = [];
      for (const down of [3, box.height / 2, box.height - 3]) {
        // Clear of icons and buttons at either end.
        for (const across of [0.45, 0.6, 0.75]) {
          const [x, y] = [(box.x + box.width * across) * scale, (box.y + down) * scale].map(Math.round);
          const seen = y >= 0 && y < screen.height ? screen.at(x, y) : null;
          if (!seen || PAINT.some((channel, i) => Math.abs(channel - seen[i]) > 40))
            hidden.push(
              `${what} at ${Math.round(down)} of ${Math.round(box.height)}px: ${seen?.join(",") ?? "off the screen"}`,
            );
        }
      }
      assert(hidden).toEqual([]);
    }).toPass();
  } finally {
    await element.evaluate((node) => {
      for (const property of ["transition", "background", "color", "caret-color", "-webkit-text-fill-color"])
        (node as HTMLElement).style.removeProperty(property);
    });
  }
}

export function keyboardSuite(phone: KeyboardPhone): void {
  describe(`the keyboard of ${phone.name}`, () => {
    let app: DeviceApp;
    /** The page's height without a keyboard. */
    let full: number;
    const height = () => app.evaluate(() => window.innerHeight);
    /** Where the book is, as its top bar tells it: "page / pages · percent". */
    const position = () => app.getByRole("slider", { name: "Reading position" }).getAttribute("aria-valuetext");

    beforeAll(async () => {
      app = await phone.launch({
        screenKeyboard: true,
        library: [BOOKS.refactoring.file],
        // More than a screen lists.
        conversations: Array.from({ length: 16 }, (_, index) => `Conversation ${index + 1}`),
      });
      full = await height();
    });
    afterAll(() => app?.close());

    const keyboardUp = async () => (await height()) < full - 150;

    /** Taps a field and waits for the keyboard to have taken its part of the page. */
    async function typeInto(field: Locator): Promise<void> {
      // Where it comes to rest: a page may still be sliding in.
      let box = await field.boundingBox();
      await expect(async () => {
        const before = box;
        await Bun.sleep(100);
        box = await field.boundingBox();
        assert(box).toEqual(before);
      }).toPass();
      if (!box) throw new Error("The field is not on the page");
      // A field that took the caret by itself has the keyboard on its way on
      // Android, while iOS waits for a touch. A tap after it came would land on
      // where the field was, which may now be a key.
      const focused = await field.evaluate((node) => node === document.activeElement);
      for (let wait = 0; focused && wait < 15 && !(await keyboardUp()); wait++) await Bun.sleep(100);
      if (!(await keyboardUp())) {
        const scale = await app.evaluate(() => window.devicePixelRatio);
        await phone.tap({ x: box.x + box.width / 2, y: box.y + box.height / 2, scale });
      }
      await expect(field).toBeFocused();
      await expect(async () => assert(await keyboardUp()).toBe(true)).toPass();
      // The page makes room; it is not pushed off the top of the screen.
      assert(await app.evaluate(() => [window.scrollY, window.visualViewport?.offsetTop ?? 0])).toEqual([0, 0]);
    }

    test("a field at the foot of a settings page comes up above the keyboard", async () => {
      const settings = await openPhoneSettingsPage(app, "AI", "Connect a model", "Model");
      await settings.getByRole("combobox", { name: "AI Provider" }).click();
      await app.getByRole("option", { name: "Custom (OpenAI-compatible)" }).click();
      await settings.getByRole("switch", { name: "Use a separate Fast model" }).click();
      const field = settings.getByRole("textbox", { name: "Fast model" });
      await field.evaluate((node) => node.scrollIntoView({ block: "end" }));
      const box = await field.boundingBox();
      // Where the keyboard is about to be.
      assert((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(full - 150);
      await typeInto(field);
      await expectUncovered(app, field, "the last field");
      await closeSettings(app);
      await expect(async () => assert(await height()).toBe(full)).toPass();
    });

    test("the Agent page's message has the keyboard right below it, and the navigation back after it", async () => {
      const navigation = app.getByRole("navigation", { name: "Primary navigation" });
      await goTo(app, "Agent");
      const message = app.getByRole("textbox", { name: "Message" });
      // Arriving asks for nothing to be typed: the navigation stays in reach.
      await Bun.sleep(1_000);
      assert(await height()).toBe(full);
      await expect(navigation).toBeInViewport();

      await typeInto(message);
      await expect(navigation).not.toBeInViewport();
      await expectUncovered(app, message, "the message");
      const box = await message.boundingBox();
      assert((await height()) - ((box?.y ?? 0) + (box?.height ?? 0))).toBeLessThan(40);

      await phone.putAway(app);
      await expect(async () => assert(await height()).toBe(full)).toPass();
      await expect(navigation).toBeInViewport();
      await expectUncovered(app, message, "the message above the navigation");
      await goTo(app, "Library");
    });

    test("one tap on the notes' search is enough to type in it, and the list keeps the room above the keys", async () => {
      await goTo(app, "Notes");
      const navigation = app.getByRole("navigation", { name: "Primary navigation" });
      const icon = app.getByRole("button", { name: "Search highlights and notes" });
      const box = await icon.boundingBox();
      if (!box) throw new Error("The search icon is not on the page");
      const scale = await app.evaluate(() => window.devicePixelRatio);
      await phone.tap({ x: box.x + box.width / 2, y: box.y + box.height / 2, scale });
      const field = app.getByRole("searchbox", { name: "Search highlights and notes" });
      await expect(field).toBeFocused();
      await expect(async () => assert(await keyboardUp()).toBe(true)).toPass();
      await expect(navigation).not.toBeInViewport();
      await expectUncovered(app, field, "the search");

      await app.getByRole("button", { name: "Close search" }).click();
      await expect(field).toHaveCount(0);
      await expect(async () => assert(await height()).toBe(full)).toPass();
      await expect(navigation).toBeInViewport();
      await goTo(app, "Library");
    });

    test("the conversations under the title end above the keyboard their search brings up", async () => {
      await goTo(app, "Agent");
      const title = app.getByRole("heading", { level: 1 }).getByRole("button");
      const list = app.getByRole("dialog", { name: "Search conversations" });
      await title.click();
      await expect(list.getByRole("option")).toHaveCount(16);
      // They come up to be chosen from: no keyboard until the search is tapped.
      await Bun.sleep(1_000);
      assert(await height()).toBe(full);
      const field = list.getByRole("combobox");
      await typeInto(field);
      await expectUncovered(app, field, "the search");
      const box = await list.boundingBox();
      assert((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(await height());

      // A finger on the title again puts them away, and does not bring them back.
      const from = await title.boundingBox();
      if (!from) throw new Error("The title is not on the page");
      const scale = await app.evaluate(() => window.devicePixelRatio);
      await phone.tap({ x: from.x + 20, y: from.y + from.height / 2, scale });
      await expect(list).toHaveCount(0);
      await Bun.sleep(500);
      await expect(list).toHaveCount(0);
      await expect(async () => assert(await height()).toBe(full)).toPass();
      await goTo(app, "Library");
    });

    test("a book's chat ends at the keyboard, with its bar in place and the book where it was", async () => {
      await openBook(app, BOOKS.refactoring.title);
      for (let page = 0; page < 3; page++) {
        await app.keyboard.press("ArrowRight");
        await Bun.sleep(800);
      }
      await showReaderControls(app);
      const place = await position();
      await app.getByRole("button", { name: "Chat", exact: true }).click();
      const chat = app.getByRole("region", { name: "Chat" });
      const message = chat.getByRole("textbox", { name: "Message" });
      await expect(message).toBeInViewport();
      const back = chat.getByRole("button", { name: "Back to the book" });
      // It rises from the bottom: its bar has a place once it has arrived.
      await expect(async () => assert((await chat.boundingBox())?.y).toBe(0)).toPass();
      const top = (await back.boundingBox())?.y;

      await typeInto(message);
      await expectUncovered(app, message, "the message");
      assert((await back.boundingBox())?.y).toBe(top as number);
      await expectUncovered(app, back, "the way back");
      // Nothing but the composer's own margin between it and the keys.
      const box = await message.boundingBox();
      assert((await height()) - ((box?.y ?? 0) + (box?.height ?? 0))).toBeLessThan(40);

      await phone.putAway(app);
      await expect(async () => assert(await height()).toBe(full)).toPass();
      await expectUncovered(app, message, "the message without a keyboard");
      await back.click();
      await expect(chat).not.toBeInViewport();
      await expect(async () => assert(await position()).toBe(place)).toPass();
    });

    test("a note and the search of a book are written above the keyboard", async () => {
      await goToChapter3(app);
      await selectPassage(app, /^“If it stinks, change it\.”/, "stinks");
      await app.getByRole("button", { name: "Add a note" }).click();
      const editor = app.getByRole("group", { name: "Notes on this passage" });
      const note = editor.getByRole("textbox", { name: "Your note" });
      await expect(note).toBeInViewport();
      // No shortcut to save it with: there is no Ctrl on these keys.
      await expect(editor.locator("kbd")).toHaveCount(0);
      await typeInto(note);
      await expectUncovered(app, note, "the note");
      await note.press("Escape");
      await expect(editor).toHaveCount(0);
      await expect(async () => assert(await height()).toBe(full)).toPass();

      await showReaderControls(app);
      await app.getByRole("button", { name: "Search this book", exact: true }).click();
      const search = app.getByRole("dialog", { name: "Search this book" }).locator("input").first();
      await expect(search).toBeInViewport();
      await typeInto(search);
      await expectUncovered(app, search, "the search");
    });
  });
}
