/**
 * The end-to-end tests every phone runs, the iOS simulator's and the Android
 * emulator's: e2e/ios and e2e/android call `phoneSuite` with their launcher.
 * They cover what a phone build changes: that the app starts and draws at
 * phone width with controls a finger can hit, finds books first in its search,
 * reads a book through the native resource scheme, turns its pages, keeps the
 * reading position across a restart, and scrolls a book with its header and
 * footer gone or out of the way. The desktop suites cover the features
 * themselves.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DeviceApp, expect, type Locator, test } from "@ahpx/understudy";
import { DEFAULT_LIBRARY, makeBook } from "../sandbox/books";
import { answerBackgroundWork, connectModel, systemStarts } from "./ai";
import {
  chooseAppearance,
  chooseFont,
  closeAppearance,
  expectFontInEveryPageColor,
  expectTextDrawnIn,
  openAppearance,
} from "./appearance";
import { FakeModel } from "./fake-model";
import { layoutFaults } from "./layout";
import type { MobileLaunchOptions } from "./mobile";
import { expectSoftPageEdges, expectTextToTheEdges } from "./page-edges";
import { rest } from "./screens";
import { expectFingerSizedControls, expectOneRow, expectUnderlinedWords } from "./touch-targets";
import {
  BOOKS,
  bookPage,
  clickWords,
  closeSettings,
  coverOf,
  DILEMMA,
  expectJumpReturnToLeave,
  goTo,
  goToChapter3,
  jumpReturn,
  leaveReader,
  openBook,
  openPhoneSettings,
  openPhoneSettingsPage,
  pageRow,
  PHONE_PLUGINS,
  phoneSettings,
  readToTheEnd,
  selectPassage,
  showReaderControls,
} from "./ui";

/** Scrolls the open book on by some lines, as this platform's tests can: a finger, or a key. */
export type ScrollOn = (app: DeviceApp) => Promise<void>;

type Point = { x: number; y: number };

/** Swipes a real finger between two points in the page's CSS pixels. */
export type Swipe = (from: Point, to: Point, options: { scale: number; ms?: number }) => Promise<void>;

/** Keys a phone does not have, and what only a computer has: windows, a pointer, a desktop. */
const COMPUTER_WORDS =
  /\b(?:ctrl|cmd|esc|shortcuts?|keyboard|mouse|click|hover|drag|windows?|desktop|computer|tray|menu bar)\b|[⌘⌥⇧⌫⌦↵↑↓]/i;

/** Where the first letter in an element stands, whatever room its box has before it. */
function textStart(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const words = document.createRange();
    words.selectNodeContents(element);
    return words.getBoundingClientRect().left;
  });
}

/** Where the plate a message is written on starts. No role: it only holds the field and its buttons. */
function plateStart(field: Locator): Promise<number> {
  return field.evaluate((element) => element.closest(".bg-plate")!.getBoundingClientRect().left);
}

/** Over how many lines an element's words run. */
function lineCount(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const words = document.createRange();
    words.selectNodeContents(element);
    return new Set([...words.getClientRects()].map((line) => Math.round(line.top))).size;
  });
}

/** Checks that nothing on the screen, scrolled out of sight or not, speaks of keys or of a computer. */
async function expectNoComputerWords(app: DeviceApp, screen: string): Promise<void> {
  await expect(async () => {
    const texts = await app.evaluate(() => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const found: string[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const element = node.parentElement;
        const text = node.textContent?.trim();
        if (!text || !element || element.closest("[inert], script, style, [role=tooltip]")) continue;
        if (element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) found.push(text);
      }
      return found;
    });
    assert(texts.length).toBeGreaterThan(0);
    assert(texts.filter((text) => COMPUTER_WORDS.test(text)).map((text) => `${screen}: ${text}`)).toEqual([]);
    await expect(app.locator("kbd")).toHaveCount(0);
  }).toPass();
}

/** Whether a line parts the navigation at the bottom from the page behind it. */
function navigationLine(app: DeviceApp): Promise<boolean> {
  return app
    .getByRole("navigation", { name: "Primary navigation" })
    .evaluate((nav) => getComputedStyle(nav).borderTopColor !== "rgba(0, 0, 0, 0)");
}

/** Which end of the screen the primary navigation is at, whether it runs to the edge, and whether the page goes on behind it to the same edge. */
function navigationPlace(app: DeviceApp): Promise<{ side: "top" | "bottom"; toEdge: boolean; overPage: boolean }> {
  return app.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="Primary navigation"]')!;
    const box = nav.getBoundingClientRect();
    const page = document.querySelector("main > header + div")!.getBoundingClientRect();
    return {
      side: box.top > window.innerHeight / 2 ? "bottom" : "top",
      toEdge: Math.abs(window.innerHeight - box.bottom) < 1,
      overPage: Math.abs(page.bottom - box.bottom) < 1,
    } as const;
  });
}

/** The header's title, which a screen reader hears with the page's name first ("Library, All books"). */
const pageTitle = (page: "Library" | "Agent" | "Notes") => new RegExp(`^${page}\\b`);

export function phoneSuite(
  platform: string,
  launch: (options?: MobileLaunchOptions) => Promise<DeviceApp>,
  swipe: Swipe,
  scrollOn: ScrollOn = (app) => app.keyboard.press("PageDown"),
  /** The address this computer's loopback has on the phone. */
  computer = "127.0.0.1",
): void {
  describe(`a fresh install on ${platform}`, () => {
    let app: DeviceApp;
    beforeAll(async () => {
      app = await launch();
    });
    afterAll(() => app?.close());

    test("the empty shelf offers the first import", async () => {
      await expect(app.getByRole("heading", { name: "Import your first book" })).toBeVisible();
      await expect(app.getByRole("button", { name: "Import", exact: true })).toBeVisible();
    });

    test("lays the page out at the phone's width", async () => {
      const { width, overflow } = await app.evaluate(() => ({
        width: window.innerWidth,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }));
      assert(width).toBeLessThan(500);
      assert(overflow).toBe(0);
      const navigation = await app.getByRole("navigation", { name: "Primary navigation" }).boundingBox();
      assert(navigation).not.toBeNull();
      assert(navigation?.x ?? -1).toBeGreaterThanOrEqual(0);
      assert((navigation?.x ?? 0) + (navigation?.width ?? Infinity)).toBeLessThanOrEqual(width + 0.5);
    });

    test("opens Settings from the More menu", async () => {
      await app.getByRole("button", { name: "More" }).click();
      await app.getByRole("button", { name: "Settings" }).click();
      const settings = app.getByRole("dialog", { name: "Settings" });
      await expect(settings).toBeVisible();
      const box = await settings.boundingBox();
      const width = await app.evaluate(() => window.innerWidth);
      assert(box).not.toBeNull();
      assert(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      assert((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(width + 0.5);
      await app.keyboard.press("Escape");
      await expect(settings).toHaveCount(0);
    });

    test("runs the built-in plugins", async () => {
      // A phone has no app resources on disk and no custom URL schemes in its
      // webview: the plugins once shipped as nothing on Android, then as
      // manifests whose code could not load.
      let settings = await openPhoneSettings(app, "Plugins");
      const installed = settings.getByRole("tabpanel", { name: "Installed" });
      for (const name of PHONE_PLUGINS) {
        await expect(installed.getByRole("switch", { name: `Enable ${name}`, exact: true })).toBeChecked();
      }
      await expect(installed.getByRole("switch", { name: /^Enable / })).toHaveCount(PHONE_PLUGINS.length);
      await settings.getByRole("button", { name: "Close settings" }).click();
      await expect(settings).toHaveCount(0);
      // Their code runs, too: the themes one of them registers are offered.
      settings = await openPhoneSettings(app, "Appearance");
      await expect(settings.getByRole("button", { name: "Gutenberg", exact: true })).toBeVisible();
      await settings.getByRole("button", { name: "Close settings" }).click();
      await expect(settings).toHaveCount(0);
    });

    test("speaks of no keys, pointer or windows", async () => {
      await goTo(app, "Agent");
      await expect(app.getByRole("textbox", { name: "Message" })).toBeVisible();
      await expectNoComputerWords(app, "Agent");
      await goTo(app, "Library");
      await expectNoComputerWords(app, "the shelf");
      await app.getByRole("button", { name: "Search" }).click();
      await expect(app.getByRole("option").first()).toBeVisible();
      await expectNoComputerWords(app, "the search");
      await app.keyboard.press("Escape");
      const sections = [
        ...["General", "Reading", "AI", "Plugins", "Appearance", "Customize", "Account", "Data & Sync", "About"],
        "Reminders",
      ];
      for (const section of sections) {
        const settings = await openPhoneSettings(app, section === "Reminders" ? "Plugins" : section);
        if (section === "Reminders") await settings.getByRole("button", { name: /^Reminders/ }).click();
        await expect(settings.getByRole("heading", { level: 1 })).toBeVisible();
        await expectNoComputerWords(app, `Settings, ${section}`);
        await closeSettings(app);
      }
    });

    test("arranges the bars it has, each within the page", async () => {
      let settings = await openPhoneSettings(app, "Customize");
      await expect(settings.getByRole("button", { name: "Reader toolbar", exact: true })).toBeVisible();
      await expect(settings.getByRole("button", { name: "Reader header", exact: true })).toHaveCount(0);
      await pageRow(settings, "Primary navigation").click();
      // A full bar once ran on under the button that resets it, which an arranged bar has.
      await settings.getByRole("button", { name: "Add Stats to the navigation" }).click();
      const reset = settings.getByRole("button", { name: "Reset to defaults" });
      await expect(reset).toHaveCount(1);
      const overlaps = await settings.evaluate((dialog) => {
        const boxes = [...dialog.querySelectorAll("button")]
          .filter((button) => button.checkVisibility())
          .map((button) => ({
            name: button.getAttribute("aria-label") ?? button.innerText,
            box: button.getBoundingClientRect(),
          }));
        return boxes.flatMap((a, index) =>
          boxes
            .slice(index + 1)
            .filter(
              ({ box }) =>
                Math.min(a.box.right, box.right) - Math.max(a.box.left, box.left) > 1 &&
                Math.min(a.box.bottom, box.bottom) - Math.max(a.box.top, box.top) > 1,
            )
            .map((b) => `${a.name} / ${b.name}`),
        );
      });
      assert(overlaps.filter((pair) => pair.includes("Reset to defaults"))).toEqual([]);
      // Stats goes back to the shelf's header, but into its More menu: that bar is an arranged one now.
      await reset.click();
      await expect(settings.getByRole("button", { name: "Add Stats to the navigation" })).toBeVisible();
      await expect(reset).toHaveCount(0);
      await closeSettings(app);
      settings = await openPhoneSettingsPage(app, "Customize", "Shelf header");
      await reset.click();
      await expect(reset).toHaveCount(0);
      await closeSettings(app);
    });

    test("lays the page out over the whole screen", async () => {
      // The webview runs edge to edge and the page clears the bars itself. An
      // iOS webview starts out keeping clear of them too, and the page then
      // stayed short of the screen by both insets until the phone was turned.
      const page = await app.evaluate(() => {
        const root = document.documentElement;
        const body = document.body.getBoundingClientRect();
        return {
          layout: [root.clientWidth, root.clientHeight],
          body: [Math.round(body.width), Math.round(body.height)],
          visible: [window.innerWidth, window.innerHeight],
          screen: [screen.width, screen.height],
        };
      });
      assert(page.visible).toEqual(page.screen);
      assert(page.layout).toEqual(page.screen);
      assert(page.body).toEqual(page.screen);
    });

    test("captures the device's screen", async () => {
      const png = await app.screenshot();
      // PNG signature, and the full screen: the page's width and at least its
      // height in device pixels, within the rounding of its CSS pixels.
      assert(Array.from(png.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
      const view = new DataView(png.buffer, png.byteOffset);
      const page = await app.evaluate(() => ({
        width: window.innerWidth,
        height: window.innerHeight,
        scale: window.devicePixelRatio,
      }));
      assert(Math.abs(view.getUint32(16) - page.width * page.scale)).toBeLessThan(page.scale);
      assert(view.getUint32(20)).toBeGreaterThan((page.height - 1) * page.scale);
    });
  });

  describe(`conversations on ${platform}`, () => {
    let app: DeviceApp;
    const button = (name: string) => app.getByRole("button", { name, exact: true });
    beforeAll(async () => {
      app = await launch({ conversations: ["What Ivan believes", "Books by Martin Fowler"] });
    });
    afterAll(() => app?.close());

    test("the Agent page's title opens them, to go to one, find one or delete one", async () => {
      await goTo(app, "Agent");
      const heading = app.getByRole("heading", { level: 1 });
      const list = app.getByRole("dialog", { name: "Search conversations" });
      const listed = (name: string) => list.getByRole("option", { name });
      // The conversations are the title's, the app's search the menu's.
      for (const name of ["Search", "Conversations"]) await expect(button(name)).toHaveCount(0);
      await button("More").click();
      await expect(button("Search")).toBeVisible();
      await app.keyboard.press("Escape");

      const title = heading.getByRole("button");
      await expect(title).toHaveText("New conversation");
      await title.click();
      await expect(listed("What Ivan believes")).toBeVisible();
      await expectFingerSizedControls(app, "the conversations");
      await expectNoComputerWords(app, "the conversations");
      // It drops from the title and stays within the screen, with no keyboard called up over it.
      const width = await app.evaluate(() => window.innerWidth);
      await expect(async () => {
        // Asked again until it has finished growing into its place.
        const [from, box] = [await title.boundingBox(), await list.boundingBox()];
        assert(Math.round(box!.x)).toBe(Math.round(from!.x));
        assert(box!.y).toBeGreaterThanOrEqual(from!.y + from!.height);
        assert(box!.x + box!.width).toBeLessThanOrEqual(width - from!.x + 1);
      }).toPass();
      await expect(list.getByRole("combobox")).not.toBeFocused();

      await listed("What Ivan believes").click();
      await expect(list).toHaveCount(0);
      await expect(title).toHaveText("What Ivan believes");
      await expect(app.getByText("Tell me: What Ivan believes")).toBeVisible();
      // What is said, the title over it and the plate under it start at one edge.
      const edges = await Promise.all([
        ...[title, app.getByText("Gladly.")].map(textStart),
        plateStart(app.getByRole("textbox", { name: "Message" })),
      ]);
      assert(Math.max(...edges) - Math.min(...edges)).toBeLessThanOrEqual(1);
      // It was opened to be read; the caret, and the keyboard over half the page, wait for a new one.
      await expect(app.getByRole("textbox", { name: "Message" })).not.toBeFocused();

      await title.click();
      await list.getByRole("combobox", { name: "Search conversations" }).fill("fowler");
      await expect(list.getByRole("option")).toHaveCount(1);
      await listed("Books by Martin Fowler").click();
      await expect(title).toHaveText("Books by Martin Fowler");
      // The one on screen deleted, the page goes on to the next.
      await title.click();
      await list.getByRole("combobox").fill("fowler");
      await expect(list.getByRole("option")).toHaveCount(1);
      // No role: an option may hold no controls, so the row's is hidden from assistive technology.
      await list.locator('[title^="Delete conversation"]').click();
      await expect(list.getByRole("option")).toHaveCount(0);
      await expect(heading).toContainText("What Ivan believes");
      await app.keyboard.press("Escape");
      await expect(list).toHaveCount(0);
    });
  });

  describe(`a small library on ${platform}`, () => {
    let app: DeviceApp;
    const button = (name: string) => app.getByRole("button", { name, exact: true });
    beforeAll(async () => {
      app = await launch({ library: [BOOKS.refactoring.file, BOOKS.karamazov.file, BOOKS.berger.file] });
    });
    afterAll(() => app?.close());

    test("the library's pages have controls a finger can hit", async () => {
      await expect(coverOf(app, BOOKS.karamazov.title)).toBeVisible();
      await expectFingerSizedControls(app, "the shelf");
      await button("More").click();
      await expect(button("Settings")).toBeVisible();
      await expectFingerSizedControls(app, "the More menu");
      await app.keyboard.press("Escape");
      await button("Search").click();
      await expect(app.getByRole("option").first()).toBeVisible();
      await expectFingerSizedControls(app, "the search");
      await app.keyboard.press("Escape");
      for (const section of ["Agent", "Notes"] as const) {
        await goTo(app, section);
        await expectFingerSizedControls(app, section);
      }
      await goTo(app, "Library");
    });

    test("the navigation stands at the bottom, under a thumb, and gives its place to selected books", async () => {
      const navigation = app.getByRole("navigation", { name: "Primary navigation" });
      const placed = () => navigationPlace(app);
      for (const page of ["Agent", "Notes", "Library"] as const) {
        await goTo(app, page);
        await expect(app.getByRole("heading", { name: pageTitle(page), level: 1 })).toBeVisible();
        assert(await placed()).toEqual({ side: "bottom", toEdge: true, overPage: true });
        // None of these pages is longer than the screen: nothing continues under the bar.
        await expect(async () => assert(await navigationLine(app)).toBe(false)).toPass();
      }
      await button("More").click();
      await button("Select books").click();
      await coverOf(app, BOOKS.berger.title).click();
      await expect(app.getByText("1 selected", { exact: true })).toBeVisible();
      for (const words of ["1 selected", "Select all", "Done"])
        assert({ words, lines: await lineCount(app.getByText(words, { exact: true })) }).toEqual({ words, lines: 1 });
      await expectFingerSizedControls(app, "the bar for selected books");
      await expect(navigation).not.toBeInViewport();
      await button("Done").click();
      await expect(navigation).toBeInViewport();
      await expect(async () =>
        assert(await placed()).toEqual({ side: "bottom", toEdge: true, overPage: true }),
      ).toPass();
    });

    test("the header says what the page shows, and the shelf's opens a collection", async () => {
      const title = app.getByRole("heading", { level: 1 });
      const collections = app.getByRole("combobox", { name: "Collections" });
      await goTo(app, "Agent");
      await expect(title).toContainText("New conversation");
      // With no other conversation there is nothing to choose from.
      await expect(title.getByRole("button")).toHaveCount(0);
      await goTo(app, "Notes");
      await expect(title).toContainText("All notes");
      // With nothing marked there is nothing to choose from either.
      await expect(app.getByRole("combobox", { name: "Show" })).toHaveCount(0);
      // What the page's own row held is in the menu.
      await button("More").click();
      await button("Import notes").click();
      const importing = app.getByRole("dialog", { name: "Import highlights and notes" });
      await expect(importing).toBeVisible();
      await importing.getByRole("button", { name: "Cancel" }).click();
      await expect(importing).toHaveCount(0);
      await button("More").click();
      await button("Export notes").click();
      await expect(app.getByRole("status").filter({ hasText: "There are no notes to export." })).toBeVisible();
      await goTo(app, "Library");
      await expect(title).toContainText("All books");
      // With no collection there is nothing to choose from.
      await expect(collections).toHaveCount(0);

      await button("More").click();
      await button("Select books").click();
      await coverOf(app, BOOKS.berger.title).click();
      await button("Add selected to collection").click();
      const add = app.getByRole("dialog", { name: "Add 1 book to…" });
      await add.getByRole("textbox", { name: "New collection" }).fill("Questions");
      await add.getByRole("button", { name: "Create" }).click();
      await expect(add).toHaveCount(0);

      await collections.click();
      await expectFingerSizedControls(app, "the shelf's collections");
      await app.getByRole("option", { name: /^Questions/ }).click();
      await expect(collections).toContainText("Questions");
      await expect(coverOf(app, BOOKS.berger.title)).toBeVisible();
      await expect(coverOf(app, BOOKS.karamazov.title)).toHaveCount(0);
      // The header has the name; the page keeps the count and what can be done.
      await expect(app.getByRole("heading", { name: "Questions", level: 2 })).toHaveCount(0);
      await expect(app.getByText("1 book", { exact: true })).toBeVisible();
      await expectFingerSizedControls(app, "a collection");
      // Nothing reaches past the page's side, which would take a swipe's movement for scrolling.
      const sideways = await app.getByText("1 book", { exact: true }).evaluate((count) => {
        const page = count.closest(".ra-scrollarea")!;
        return page.scrollWidth - page.clientWidth;
      });
      assert(sideways).toBe(0);

      await collections.click();
      await app.getByRole("option", { name: /^All books/ }).click();
      await expect(coverOf(app, BOOKS.karamazov.title)).toBeVisible();
      await expect(coverOf(app, BOOKS.berger.title)).toHaveCount(0);

      // Gone, it leaves the shelf as it was.
      await collections.click();
      await app.getByRole("option", { name: /^Questions/ }).click();
      await button("Delete collection").click();
      await app.getByRole("dialog", { name: "Delete collection?" }).getByRole("button", { name: "Delete" }).click();
      await expect(coverOf(app, BOOKS.berger.title)).toBeVisible();
      await expect(collections).toHaveCount(0);
      await expect(title).toContainText("All books");
    });

    test("a swipe turns to the page beside, and the pages end where the navigation does", async () => {
      const screen = await app.evaluate(() => ({
        width: window.innerWidth,
        height: window.innerHeight,
        scale: window.devicePixelRatio,
      }));
      // Clear of the screen's edges, which are the system's, and of the header and the bar.
      const across = (from: number, to: number, ms?: number) => {
        const y = screen.height * 0.6;
        return swipe({ x: screen.width * from, y }, { x: screen.width * to, y }, { scale: screen.scale, ms });
      };
      const shows = async (page: "Library" | "Agent" | "Notes") => {
        await expect(app.getByRole("heading", { name: pageTitle(page), level: 1 })).toBeVisible();
        const link = app
          .getByRole("navigation", { name: "Primary navigation" })
          .getByRole("button", { name: page, exact: true });
        await expect(link).toHaveAttribute("aria-current", "page");
        // At rest: one page, in its place.
        await expect(async () => {
          const panes = await app.evaluate(() =>
            [...document.querySelectorAll("main > header + div > div > .ra-scrollarea")]
              .filter((pane) => pane.checkVisibility())
              .map((pane) => Math.round(pane.getBoundingClientRect().left)),
          );
          assert(panes).toEqual([0]);
        }).toPass();
      };
      await goTo(app, "Library");
      await across(0.8, 0.2);
      await shows("Agent");
      await across(0.8, 0.2);
      await shows("Notes");
      await across(0.8, 0.2);
      await shows("Notes");
      await across(0.2, 0.8);
      await shows("Agent");
      // Barely moved, and not flicked: the page stays.
      await across(0.5, 0.65, 900);
      await shows("Agent");
      await across(0.2, 0.8);
      await shows("Library");
      await expect(coverOf(app, BOOKS.berger.title)).toBeInViewport();

      // Selecting books holds the shelf where it is.
      await button("More").click();
      await button("Select books").click();
      await across(0.8, 0.2);
      await button("Done").click();
      await shows("Library");
    });

    test("the navigation moves to the top when asked to, stays there across a restart, and moves back", async () => {
      const place = async (name: "Top" | "Bottom") => {
        const settings = await openPhoneSettingsPage(app, "Customize", "Primary navigation");
        await settings.getByRole("button", { name, exact: true }).click();
        await closeSettings(app);
      };
      await place("Top");
      await expect(async () => assert((await navigationPlace(app)).side).toBe("top")).toPass();
      await expect(app.getByRole("heading", { name: pageTitle("Library"), level: 1 })).toHaveCount(0);
      for (const page of ["Agent", "Notes", "Library"] as const) await goTo(app, page);
      await expectFingerSizedControls(app, "the shelf with its navigation at the top");
      app = await app.restart();
      await expect(coverOf(app, BOOKS.karamazov.title)).toBeVisible();
      assert((await navigationPlace(app)).side).toBe("top");
      await place("Bottom");
      await expect(async () => assert((await navigationPlace(app)).side).toBe("bottom")).toPass();
    });

    test("a page is added to the navigation where it is arranged, which shows it as it will stand", async () => {
      const names = (scope: string) =>
        app.evaluate(
          (selector) => [...document.querySelectorAll(selector)].map((button) => button.textContent!.trim()),
          scope,
        );
      const bar = () => names('nav[aria-label="Primary navigation"] button');
      const preview = () => names('[role=list][aria-label="Primary navigation"] > [role=listitem] button');

      const settings = await openPhoneSettingsPage(app, "Customize", "Primary navigation");
      const arranged = settings.getByRole("list", { name: "Primary navigation", exact: true });
      await expect(arranged).not.toContainText("/");
      await settings.getByRole("button", { name: "Add Stats to the navigation" }).click();
      await expect(arranged.getByRole("button", { name: "Stats", exact: true })).toBeVisible();
      const shown = ["Library", "Agent", "Notes", "Stats"];
      assert(await preview()).toEqual(shown);
      // Full: the plugins' pages wait.
      await expect(settings.getByRole("button", { name: /^Add .* to the navigation$/ }).first()).toBeDisabled();
      await expectFingerSizedControls(app, "the arrangement of a full navigation");
      await closeSettings(app);
      await expect(async () => assert(await bar()).toEqual(shown)).toPass();

      await openPhoneSettingsPage(app, "Customize", "Primary navigation");
      await settings.getByRole("button", { name: "Reset to defaults" }).click();
      await expect(arranged.getByRole("button")).toHaveCount(3);
      await closeSettings(app);
      await expect(app.getByRole("navigation", { name: "Primary navigation" }).getByRole("button")).toHaveCount(3);
    });

    test("a settings page is named once, and has controls a finger can hit", async () => {
      const sections = [
        "General",
        "Reading",
        "AI",
        "Plugins",
        "Appearance",
        "Customize",
        "Account",
        "Data & Sync",
        "About",
      ];
      for (const section of sections) {
        const settings = await openPhoneSettings(app, section);
        await expect(settings.getByRole("heading", { level: 1 })).toBeAttached();
        const names = await settings.evaluate((dialog) => {
          const title = dialog.querySelector("h1")!.textContent!.trim();
          const walker = document.createTreeWalker(dialog, NodeFilter.SHOW_TEXT);
          let shown = 0;
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const box = node.parentElement!.getBoundingClientRect();
            // What only assistive technology reads is a pixel in size.
            if (node.textContent?.trim() === title && box.width > 1 && box.height > 1) shown += 1;
          }
          return { title, shown };
        });
        assert({ section, ...names }).toEqual({ section, title: section, shown: 1 });
        await expectFingerSizedControls(app, `Settings, ${section}`);
        if (section === "Reading") await expectUnderlinedWords(app, `Settings, ${section}`);
        await closeSettings(app);
      }
    });

    test("a book without a cover image has its title on one, each word whole", async () => {
      const cover = coverOf(app, BOOKS.refactoring.title).getByRole("img");
      await expect(cover).toBeVisible();
      const { broken, overlaps } = await cover.evaluate((element) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const broken: string[] = [];
        const blocks: DOMRect[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? "";
          if (!text.trim()) continue;
          blocks.push(node.parentElement!.getBoundingClientRect());
          for (const word of text.matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            const lines = new Set([...range.getClientRects()].map((line) => Math.round(line.top)));
            if (lines.size > 1) broken.push(word[0]);
          }
        }
        return {
          broken,
          overlaps: blocks.filter((block, index) => blocks.slice(index + 1).some((next) => next.top < block.bottom - 1))
            .length,
        };
      });
      assert(broken).toEqual([]);
      assert(overlaps).toBe(0);
    });

    test("the search finds something to read before it offers a command", async () => {
      await button("Search").click();
      const search = app.getByRole("combobox");
      await expect(search).toBeVisible();
      await expect(app.getByRole("option")).toHaveCount(3);
      await search.fill("refactoring");
      await expect(app.getByRole("option").first()).toContainText(BOOKS.refactoring.title);
      await search.fill("");
      await expect(app.getByRole("option")).toHaveCount(3);
      // The commands are still there for whoever types one.
      await search.fill("settings");
      await expect(app.getByRole("option", { name: /Settings/ }).first()).toBeVisible();
      await search.fill("fowler");
      await app.getByRole("option").first().click();
      // The shelf goes once the book is ready; its navigation went before, with the search's keyboard.
      await expect(button("More")).toHaveCount(0, { timeout: 20_000 });
      await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 20_000 });
      await showReaderControls(app);
      await expect(app.getByText(BOOKS.refactoring.title, { exact: true }).first()).toBeAttached();
      await leaveReader(app);
    });

    test("a chat says that it needs an AI, with the way to choose one, before anything is asked", async () => {
      const notice = app.getByText("AI isn’t set up yet");
      const settings = app.getByRole("dialog").filter({ has: button("Close settings") });
      const leadsToSettings = async () => {
        await expect(notice).toBeVisible();
        await button("Open settings").click();
        await expect(settings.getByRole("heading", { name: "AI", level: 1 })).toBeAttached();
        await closeSettings(app);
        await expect(notice).toBeVisible();
      };
      await goTo(app, "Agent");
      await leadsToSettings();
      await goTo(app, "Library");
      await openBook(app, BOOKS.refactoring.title);
      await showReaderControls(app);
      await button("Chat").click();
      await leadsToSettings();
      await expectFingerSizedControls(app, "a book's chat");
      await button("Back to the book").click();
      await expect(app.getByRole("region", { name: "Chat" })).not.toBeInViewport();
    });

    test("the way back from a jump leaves the page by itself, and returns with the reader's bars", async () => {
      await goToChapter3(app);
      await expectFingerSizedControls(app, "the way back");
      await expectJumpReturnToLeave(app);
      await showReaderControls(app);
      await expect(jumpReturn(app)).toBeVisible();
      await expectFingerSizedControls(app, "the reader's bars");
      await jumpReturn(app).getByRole("button", { name: "Stay here" }).click();
      await expect(jumpReturn(app)).toHaveCount(0);
    });

    test("a book's contents and the menus over its words have controls a finger can hit, in one row", async () => {
      await showReaderControls(app);
      await button("Table of contents").click();
      await expect(app.getByRole("dialog", { name: "Table of contents" })).toBeVisible();
      await expectFingerSizedControls(app, "the contents");
      await goToChapter3(app);
      await selectPassage(app, /^“If it stinks, change it\.”/, "stinks");
      await expect(button("Highlight")).toBeVisible();
      await expectFingerSizedControls(app, "a selection's menu");
      await expectOneRow(app, "Actions for the selection");
      await button("Highlight").click();
      await expect(button("Highlight")).toHaveCount(0);

      // A tapped highlight offers more than a phone's row holds: what does not
      // fit is behind More, while the colors and Remove stay in the bar.
      await clickWords(bookPage(app).getByText(/^“If it stinks, change it\.”/), "stinks");
      const mark = app.getByRole("toolbar", { name: "Actions for the mark" });
      await expect(mark.getByRole("button", { name: "Remove", exact: true })).toBeVisible();
      await expectFingerSizedControls(app, "a highlight's menu");
      await expectOneRow(app, "Actions for the mark");
      // Ends the menu and keeps the highlight, which the Notes page lists below.
      await mark.getByRole("button", { name: "Recolor green" }).click();
      await expect(mark).toHaveCount(0);
      await leaveReader(app);
    });

    test("the Notes title chooses what the page lists, and the header's search looks through it", async () => {
      await goTo(app, "Notes");
      const title = app.getByRole("combobox", { name: "Show" });
      const mark = app.getByRole("button", { name: /stinks/ });
      await expect(title).toContainText("All notes");
      await expect(mark).toBeVisible();
      const choose = async (name: RegExp) => {
        await title.click();
        await app.getByRole("option", { name }).click();
      };
      await title.click();
      await expect(app.getByRole("group", { name: "Books" }).getByRole("option")).toHaveCount(1);
      await expectFingerSizedControls(app, "what the notes page can show");
      // The list keeps the page's margin on its far side too, however long a book's title is.
      const [from, list] = [await title.boundingBox(), await app.getByRole("listbox").boundingBox()];
      const width = await app.evaluate(() => window.innerWidth);
      assert(list!.x + list!.width).toBeLessThanOrEqual(width - from!.x + 1);
      await app.getByRole("option", { name: /^Notes/ }).click();
      await expect(mark).toHaveCount(0);
      await choose(/^Highlights/);
      await expect(mark).toBeVisible();
      await choose(/^Refactoring/);
      await expect(title).toContainText("Refactoring");
      await expect(mark).toBeVisible();
      await choose(/^All notes/);

      // The title is the only place for the kinds, the header the only one for the search.
      await expect(button("Search highlights and notes")).toHaveCount(1);
      await button("Search highlights and notes").click();
      const field = app.getByRole("searchbox", { name: "Search highlights and notes" });
      await expect(field).toBeFocused();
      await expect(title).toHaveCount(0);
      await expectFingerSizedControls(app, "the notes' search");
      await field.fill("nothing like it");
      await expect(mark).toHaveCount(0);
      await field.fill("STINKS");
      await expect(mark).toBeVisible();
      await button("Close search").click();
      await expect(field).toHaveCount(0);
      await expect(title).toContainText("All notes");
      await goTo(app, "Library");
    });
  });

  describe(`a long shelf on ${platform}`, () => {
    let app: DeviceApp;
    const files = mkdtempSync(join(tmpdir(), "readaware-long-shelf-"));
    beforeAll(async () => {
      const library = Array.from({ length: 24 }, (_, index) => {
        const file = join(files, `${index}.epub`);
        writeFileSync(file, makeBook(index, { ...DEFAULT_LIBRARY, chapters: 1, kilobytes: 1 }));
        return file;
      });
      app = await launch({ library });
    });
    afterAll(async () => {
      await app?.close();
      rmSync(files, { recursive: true, force: true });
    });

    test("the navigation is out of the way while the shelf is scrolled, and back once it rests", async () => {
      const navigation = app.getByRole("navigation", { name: "Primary navigation" });
      await expect(navigation).toBeInViewport();
      // The line comes once the shelf is drawn and has something under the bar.
      await expect(async () => assert(await navigationLine(app)).toBe(true)).toPass();
      const screen = await app.evaluate(() => ({
        width: window.innerWidth,
        height: window.innerHeight,
        scale: window.devicePixelRatio,
      }));
      // How far down the bar was in each frame, and how tall the page: read back once it is over.
      await app.evaluate(() => {
        const seen: { left: number; page: number }[] = [];
        Object.assign(window, { barSeen: seen });
        const watch = () => {
          if (!("barSeen" in window)) return;
          const bar = document.querySelector('nav[aria-label="Primary navigation"]')!.getBoundingClientRect();
          const page = document.querySelector("main > header + div")!.getBoundingClientRect();
          seen.push({ left: window.innerHeight - bar.top, page: page.height });
          requestAnimationFrame(watch);
        };
        watch();
      });
      const x = screen.width / 2;
      await swipe({ x, y: screen.height * 0.7 }, { x, y: screen.height * 0.35 }, { scale: screen.scale, ms: 400 });
      await expect(async () => {
        const { left, page } = await app.evaluate(() => {
          const frames = (window as unknown as { barSeen: { left: number; page: number }[] }).barSeen;
          return {
            left: Math.min(...frames.map((frame) => frame.left)),
            page: new Set(frames.map((f) => f.page)).size,
          };
        });
        assert(left).toBeLessThan(1);
        assert(page).toBe(1);
      }).toPass();
      await expect(async () =>
        assert(await navigationPlace(app)).toMatchObject({ side: "bottom", toEdge: true }),
      ).toPass();
      await app.evaluate(() => Reflect.deleteProperty(window, "barSeen"));
    });
  });

  describe(`a passage translated on ${platform}`, () => {
    const SENTENCES = ["Now comes the dilemma.", "It is easy to explain how to delete an instance variable"];
    const TRANSLATED = ["难题来了。", "怎样删掉一个实例变量，这很容易讲清楚"];
    let app: DeviceApp;
    const model = FakeModel.start();
    answerBackgroundWork(model);
    model.respond(systemStarts("You are a literary translator embedded in a reading app."), {
      text: TRANSLATED.map((sentence, index) => `[${index + 1}] ${sentence}`).join("\n"),
    });
    model.respond(systemStarts("You are a meticulous lexicographer embedded in a reading app."), {
      text: `GIST: Here: a hard choice.\nHEADWORD: dilemma\n${"SENSE: noun | A choice between two bad ends.\n".repeat(12)}`,
    });
    beforeAll(async () => {
      app = await launch({ library: [BOOKS.refactoring.file] });
      await connectModel(app, model, {
        open: (phone) => openPhoneSettings(phone, "AI"),
        baseUrl: model.baseUrl.replace("127.0.0.1", computer),
        asks: platform.includes("iOS"),
      });
    });
    afterAll(async () => {
      await app?.close();
      await model.stop();
    });

    test("in a sheet, whose words open in another over its lower half", async () => {
      const looks = async (screen: string) => {
        await rest(app);
        assert({ screen, faults: await layoutFaults(app) }).toEqual({ screen, faults: [] });
        await expectFingerSizedControls(app, screen);
      };
      await openBook(app, BOOKS.refactoring.title);
      await goToChapter3(app);
      await selectPassage(app, DILEMMA, SENTENCES.join(" "));
      await app.getByRole("button", { name: "Translate", exact: true }).click();
      const passage = app.getByRole("dialog", { name: "Translate" });
      await expect(passage.getByText(TRANSLATED[1]!)).toBeVisible();
      await expect(passage.getByRole("button", { name: "Close" })).toHaveCount(0);
      await looks("the translation");

      const height = await app.evaluate(() => window.innerHeight);
      const bottomOf = async (at: Locator) => {
        const box = (await at.boundingBox())!;
        return box.y + box.height;
      };
      const word = (name: string) => passage.getByRole("button", { name, exact: true });
      const sheet = (name: string) => app.getByRole("dialog", { name, exact: true });
      await word("variable").click();
      await expect(sheet("variable").getByText("A choice between two bad ends.").first()).toBeVisible();
      await looks("a word of the translation");
      const top = (await sheet("variable").boundingBox())!.y;
      assert(top).toBeGreaterThan(height * 0.45);
      assert(await bottomOf(word("variable"))).toBeLessThan(top);
      assert(Math.round(await bottomOf(sheet("variable")))).toBe(height);

      // The next word takes the sheet over; beside the words, a press puts it away and the translation stays.
      await word("dilemma").click();
      await expect(sheet("variable")).toHaveCount(0);
      await expect(sheet("dilemma")).toBeVisible();
      await passage.getByText(TRANSLATED[0]!).click();
      await expect(sheet("dilemma")).toHaveCount(0);
      await expect(passage).toBeVisible();
      await app.keyboard.press("Escape");
      await expect(passage).toHaveCount(0);
    });
  });

  describe(`reading on ${platform}`, () => {
    let app: DeviceApp;
    beforeAll(async () => {
      app = await launch({ library: [BOOKS.karamazov.file] });
    });
    afterAll(() => app?.close());

    test("opens a book with its images and turns pages", async () => {
      await openBook(app, BOOKS.karamazov.title);
      const cover = bookPage(app).getByRole("img", { name: "cover" });
      await expect(cover).toBeInViewport({ timeout: 20_000 });
      // The image arrives from the book file through the native resource scheme.
      await expect(async () => {
        const image = await cover.evaluate((element) => {
          const img = element as HTMLImageElement;
          return { complete: img.complete, width: img.naturalWidth, src: img.currentSrc };
        });
        assert(image.complete).toBe(true);
        assert(image.width).toBeGreaterThan(0);
        assert(image.src).toContain("rablob");
      }).toPass();

      // A phone animates each turn: each key waits until the page it turns
      // to has arrived, as a reader's would. The cover, the copyright page,
      // then the author's foreword.
      const copyright = bookPage(app).getByText("版权信息", { exact: true });
      const foreword = bookPage(app).getByRole("heading", { name: "作者的话" });
      await app.keyboard.press("ArrowRight");
      await expect(copyright).toBeInViewport();
      await app.keyboard.press("ArrowRight");
      await expect(foreword).toBeInViewport();
      await app.keyboard.press("ArrowLeft");
      await expect(copyright).toBeInViewport();
      await app.keyboard.press("ArrowRight");
      await expect(foreword).toBeInViewport();
    });

    test("the controls called up while a page is still turning stay, and the next turn puts them away", async () => {
      const back = app.getByRole("button", { name: "Back to shelf" });
      await expect(back).not.toBeVisible();
      await app.keyboard.press("ArrowLeft");
      await app.keyboard.press(" ");
      await expect(bookPage(app).getByText("版权信息", { exact: true })).toBeInViewport();
      // The turn is reported when it is over, and the controls take a moment to go.
      await Bun.sleep(1_000);
      await expect(back).toBeVisible();
      await app.keyboard.press("ArrowRight");
      await expect(bookPage(app).getByRole("heading", { name: "作者的话" })).toBeInViewport();
      await expect(back).not.toBeVisible();
    });

    test("the font chosen for the text is the one it is drawn in, whatever the page color", async () => {
      await chooseFont(app, "Literata");
      await expectTextDrawnIn(app, "Literata");
      await expectFontInEveryPageColor(app, "Literata");
      await closeAppearance(app);
    });

    test("keeps the reader's top bar below the status bar", async () => {
      // The page runs edge to edge, under the status bar, and the bar is laid
      // out below it from the safe-area insets. Older Android webviews report
      // none of their own (the shell hands them over); without them the bar's
      // buttons sat in the status bar, out of reach.
      const statusBar = await app.evaluate(() => {
        const probe = document.createElement("div");
        probe.style.cssText = "position:fixed;top:0;left:0;width:1px;height:var(--ra-safe-top);visibility:hidden";
        document.body.append(probe);
        const height = probe.getBoundingClientRect().height;
        probe.remove();
        return height;
      });
      assert(statusBar).toBeGreaterThan(0);
      // The bar slides away after a page turn and counts as shown until it has
      // gone, so measure it once it is back in place.
      const back = app.getByRole("button", { name: "Back to shelf" });
      await expect(async () => {
        await showReaderControls(app);
        assert((await back.boundingBox())?.y ?? -1).toBeGreaterThanOrEqual(statusBar);
      }).toPass();
    });

    test("the chat rises from the bottom as a page of its own, over the reader's bars, and leads back down to the book", async () => {
      await showReaderControls(app);
      // Out of sight it waits below the screen, where its button is, not beside it.
      const place = () =>
        app.evaluate(() => {
          const { left, top } = document.querySelector('section[aria-label="Chat"]')!.getBoundingClientRect();
          return { left, below: top >= window.innerHeight };
        });
      assert(await place()).toEqual({ left: 0, below: true });
      await app.getByRole("button", { name: "Chat", exact: true }).click();
      const chat = app.getByRole("region", { name: "Chat" });
      const message = chat.getByRole("textbox", { name: "Message" });
      await expect(message).toBeInViewport();
      // The whole screen is the chat's, from the status bar to the home indicator.
      const foreign = () =>
        app.evaluate(() => {
          const page = document.querySelector('section[aria-label="Chat"]')!;
          return [1, 0.25, 0.5, 0.75, 0].filter((down) => {
            const y = Math.min(window.innerHeight - 1, Math.max(1, window.innerHeight * down));
            return ![0.1, 0.5, 0.9].every((across) =>
              page.contains(document.elementFromPoint(window.innerWidth * across, y)),
            );
          });
        });
      await expect(async () => assert(await foreign()).toEqual([])).toPass();
      // Nothing between what is typed and the screen's end but the safe area.
      const below = await app.evaluate(() => {
        const send = document.querySelector('section[aria-label="Chat"] textarea')!;
        return window.innerHeight - send.getBoundingClientRect().bottom;
      });
      assert(below).toBeLessThan(80);

      await chat.getByRole("button", { name: "Back to the book" }).click();
      await expect(chat).not.toBeInViewport();
      await expect(async () => assert(await place()).toEqual({ left: 0, below: true })).toPass();
      await expect(app.getByRole("button", { name: "Back to shelf" })).toBeInViewport();
      await expect(app.getByRole("button", { name: "Table of contents", exact: true })).toBeInViewport();
    });

    test("what goes with a message is behind the +, which leads to where questions are written, and holds them", async () => {
      const question = "What did I miss here?";
      await showReaderControls(app);
      await app.getByRole("button", { name: "Chat", exact: true }).click();
      const chat = app.getByRole("region", { name: "Chat" });
      const add = chat.getByRole("button", { name: "Add", exact: true });
      await add.click();
      await expect(app.getByRole("button", { name: "Attach image" })).toBeInViewport();
      await expectFingerSizedControls(app, "what goes with a message");
      await app.getByRole("button", { name: "Saved questions…" }).click();
      const settings = phoneSettings(app);
      await expect(settings.getByRole("heading", { name: "Saved questions", level: 1 })).toBeAttached();
      await settings.getByRole("button", { name: "Add a question" }).click();
      await settings.getByRole("textbox", { name: "Question" }).fill(question);
      await expectFingerSizedControls(app, "a question being written");
      await settings.getByRole("button", { name: "Save", exact: true }).click();
      await expect(settings.getByRole("button", { name: question })).toBeVisible();
      await closeSettings(app);
      await add.click();
      await expect(app.getByRole("button", { name: question })).toBeInViewport();
      await expectFingerSizedControls(app, "what goes with a message, a question too");
      await app.keyboard.press("Escape");
      await expect(app.getByRole("button", { name: question })).toHaveCount(0);
      await chat.getByRole("button", { name: "Back to the book" }).click();
      await expect(chat).not.toBeInViewport();
    });

    test("keeps the reading position across a restart", async () => {
      app = await app.restart();
      await openBook(app, BOOKS.karamazov.title);
      await expect(bookPage(app).getByRole("heading", { name: "作者的话" })).toBeInViewport({ timeout: 20_000 });
      await expect(bookPage(app).getByRole("img", { name: "cover" })).toHaveCount(0);
    });

    const stripsInScroll = () => app.getByRole("switch", { name: "Header and footer in scroll mode" });

    test("a scrolled book has the whole screen, without the header and footer its pages have", async () => {
      await expect(app.getByLabel("Header", { exact: true })).toHaveCount(1);
      await expect(app.getByLabel("Footer", { exact: true })).toHaveCount(1);
      await openAppearance(app, "Page");
      await expect(stripsInScroll()).toHaveCount(0);
      await chooseAppearance(app, "Reading Mode", "Scroll");
      await expect(stripsInScroll()).toHaveAttribute("aria-checked", "false");
      await app.keyboard.press("Escape");
      await expect(stripsInScroll()).toHaveCount(0);
      await expect(app.locator("foliate-paginator")).toHaveAttribute("flow", "scrolled");
      await expectTextToTheEdges(app);
    });

    test("a scrolled book's header and footer, once asked for, step aside while it scrolls and leave their room to the text", async () => {
      await openAppearance(app, "Page");
      await stripsInScroll().click();
      await expect(stripsInScroll()).toHaveAttribute("aria-checked", "true");
      await app.keyboard.press("Escape");
      await expect(stripsInScroll()).toHaveCount(0);
      const strips = () =>
        app.evaluate(() =>
          ["Header", "Footer"].map((name) => {
            const strip = document.querySelector(`[aria-label="${name}"]`);
            return strip ? Number(getComputedStyle(strip).opacity) : null;
          }),
        );
      const shown = () => expect(async () => assert(await strips()).toEqual([1, 1])).toPass();
      await expect(async () => {
        // The controls cover the strips, and go with a scroll.
        if ((await strips()).includes(0)) await scrollOn(app);
        await Bun.sleep(900);
        assert(await strips()).toEqual([1, 1]);
      }).toPass();

      // What each frame of the scroll showed, read back once it is over.
      await app.evaluate(() => {
        const seen: number[][] = [];
        Object.assign(window, { stripsSeen: seen });
        const watch = () => {
          if (!("stripsSeen" in window)) return;
          seen.push(
            ['[aria-label="Header"]', '[aria-label="Footer"]', "[data-ra-page-edges]"].map((part) =>
              Number(getComputedStyle(document.querySelector(part)!).opacity),
            ),
          );
          requestAnimationFrame(watch);
        };
        watch();
      });
      await scrollOn(app);
      await Bun.sleep(300);
      await shown();
      const seen = await app.evaluate(() => {
        const frames = (window as unknown as { stripsSeen: number[][] }).stripsSeen;
        Reflect.deleteProperty(window, "stripsSeen");
        return frames;
      });
      assert(seen.some((parts) => parts.every((opacity) => opacity === 0))).toBe(true);
      // The book itself lies behind what steps aside, from edge to edge of the
      // screen; at rest the page's paper is back over its ends.
      const page = await app.locator("foliate-paginator").evaluate((book) => {
        const box = book.getBoundingClientRect();
        const edges = document.querySelector("[data-ra-page-edges]")!;
        const covered = [1, window.innerHeight / 2, window.innerHeight - 1].map((y) =>
          edges.contains(document.elementFromPoint(window.innerWidth / 2, y)),
        );
        // Within the rounding of CSS pixels.
        const near = (side: number) => Math.abs(Math.round(side));
        return { above: near(box.top), below: near(window.innerHeight - box.bottom), covered };
      });
      assert(page).toEqual({ above: 0, below: 0, covered: [true, false, true] });
    });

    test("a scrolled book fades out at its header and footer, and no line stays faded", async () => {
      await expectSoftPageEdges(app);
    });

    test("a finger turns to the end of the book and back, over pages and over scrolled text", async () => {
      const screen = await app.evaluate(() => ({
        width: window.innerWidth,
        height: window.innerHeight,
        scale: window.devicePixelRatio,
      }));
      const across = (from: number, to: number) => {
        const y = screen.height * 0.4;
        return swipe({ x: screen.width * from, y }, { x: screen.width * to, y }, { scale: screen.scale });
      };
      const along = (from: number, to: number) => {
        const x = screen.width / 2;
        return swipe({ x, y: screen.height * from }, { x, y: screen.height * to }, { scale: screen.scale });
      };
      const end = await readToTheEnd(app, BOOKS.karamazov.title);
      await expectFingerSizedControls(app, "the end of the book");
      for (let round = 0; round < 2; round++) {
        // Scrolled text: pulled down, back up to its last lines; pushed past them, on again.
        await along(0.3, 0.7);
        await expect(end).toHaveCount(0);
        await expect(async () => {
          await along(0.7, 0.3);
          await expect(end).toBeVisible({ timeout: 1_500 });
        }).toPass();
      }

      await along(0.3, 0.7);
      await expect(end).toHaveCount(0);
      await openAppearance(app, "Page");
      await chooseAppearance(app, "Reading Mode", "Single Page");
      await app.keyboard.press("Escape");
      await expect(app.locator("foliate-paginator")).not.toHaveAttribute("flow", "scrolled");
      await readToTheEnd(app, BOOKS.karamazov.title);
      for (let round = 0; round < 3; round++) {
        await across(0.2, 0.8);
        await expect(end).toHaveCount(0);
        await across(0.8, 0.2);
        await expect(end).toBeVisible();
      }
      await end.getByRole("button", { name: "Back to the shelf" }).click();
      await expect(coverOf(app, BOOKS.karamazov.title)).toBeVisible();
    });
  });
}
