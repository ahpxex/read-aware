/**
 * The end-to-end tests of what a phone covers of the window: the status bar,
 * the display cutout, the home indicator and Android's navigation bar. Every
 * phone runs them, upright and turned, on a dark app over a light system:
 * e2e/ios and e2e/android call `safeAreaSuite` with their phone.
 *
 * Understudy clicks inside the page, so a button under the clock still answers
 * a test that presses it. These tests measure instead: on each screen,
 * `coveredBySystem` lists the controls and the words that reach into a safe
 * area, and there may be none.
 */
import { afterAll, beforeAll, beforeEach, describe, expect as assert, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DeviceApp, expect, type Locator } from "@ahpx/understudy";
import { type Pixels, readPng } from "./images";
import type { MobileLaunchOptions, Orientation } from "./mobile";
import {
  backToShelf,
  BOOKS,
  bookPage,
  closeDetails,
  closeSettings,
  coverOf,
  DILEMMA,
  goTo,
  goToChapter3,
  leaveReader,
  openBook,
  openPhoneSettings,
  phoneSettings,
  selectPassage,
  showReaderControls,
} from "./ui";

export interface TurnablePhone {
  name: string;
  launch(options: MobileLaunchOptions): Promise<DeviceApp>;
  turn(orientation: Orientation): Promise<void>;
  /** Whether the status bar still shows over a landscape app; an iPhone drops it. */
  landscapeStatusBar: boolean;
}

interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** The window's safe-area insets as the page knows them, in CSS pixels. Android's shrink while the status bar is hidden. */
function safeAreas(app: DeviceApp): Promise<Insets> {
  return app.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:fixed;visibility:hidden;padding:var(--ra-safe-top) var(--ra-safe-right) var(--ra-safe-bottom) var(--ra-safe-left)";
    document.documentElement.append(probe);
    const style = getComputedStyle(probe);
    const insets = {
      top: parseFloat(style.paddingTop),
      right: parseFloat(style.paddingRight),
      bottom: parseFloat(style.paddingBottom),
      left: parseFloat(style.paddingLeft),
    };
    probe.remove();
    return insets;
  });
}

/**
 * What the shown screen draws under a system bar or a cutout, one line each:
 * controls, words, and cards that float over the page. A surface that runs to
 * the window's edge may (its background belongs there); what it holds may not.
 * What a scroller can still bring clear of the bottom is judged at its end.
 * Reports the screen as moving while an animation runs, for the caller to retry.
 */
function coveredBySystem(app: DeviceApp, safe: Insets): Promise<string[]> {
  return app.evaluate((insets) => {
    const moving = document.getAnimations().filter((animation) => {
      const end = animation.effect?.getComputedTiming().endTime;
      return animation.playState === "running" && Number.isFinite(Number(end));
    });
    if (moving.length > 0) return ["the screen is still moving"];

    const width = window.innerWidth;
    const height = window.innerHeight;
    const found = new Map<string, string>();
    const bands = {
      top: new DOMRect(0, 0, width, insets.top),
      bottom: new DOMRect(0, height - insets.bottom, width, insets.bottom),
      left: new DOMRect(0, 0, insets.left, height),
      right: new DOMRect(width - insets.right, 0, insets.right, height),
    };
    const overlap = (a: DOMRect, b: DOMRect) => {
      const left = Math.max(a.left, b.left);
      const top = Math.max(a.top, b.top);
      return new DOMRect(
        left,
        top,
        Math.max(0, Math.min(a.right, b.right) - left),
        Math.max(0, Math.min(a.bottom, b.bottom) - top),
      );
    };
    /** The part of a box its ancestors let show; null when it is hidden or see-through. */
    const shown = (element: Element, box: DOMRect): DOMRect | null => {
      if (getComputedStyle(element).visibility === "hidden") return null;
      let opacity = 1;
      let rect = box;
      let clipped = true;
      for (let at: Element | null = element; at; at = at.parentElement) {
        const style = getComputedStyle(at);
        opacity *= Number(style.opacity);
        if (clipped && at !== element && at !== document.body && style.overflow !== "visible") {
          rect = overlap(rect, at.getBoundingClientRect());
        }
        // A fixed box is laid out from the window: what scrolls around it does not clip it.
        if (style.position === "fixed") clipped = false;
      }
      return opacity < 0.1 || rect.width < 1 || rect.height < 1 ? null : rect;
    };
    const check = (element: Element, box: DOMRect, label: string, sides: (keyof typeof bands)[]) => {
      const rect = shown(element, box);
      if (!rect) return;
      for (const side of sides) {
        const under = overlap(rect, bands[side]);
        if (under.width < 2 || under.height < 2) continue;
        // Behind another surface, such as the page under a dialog.
        const hit = document.elementFromPoint(under.left + under.width / 2, under.top + under.height / 2);
        if (hit && !element.contains(hit) && !hit.contains(element)) continue;
        const depth = Math.round(side === "top" || side === "bottom" ? under.height : under.width);
        found.set(`${side} ${label}`, `${label} is ${depth}px under the ${side} edge's safe area`);
      }
    };
    // The reader's top bar is one of them: all of it is the position slider.
    const SURFACES = "[role=dialog], [role=status], [role=listbox], [role=menu], [role=slider]";
    const nameOf = (element: Element) =>
      (element.getAttribute("aria-label") ?? element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 48);
    const scan = (sides: (keyof typeof bands)[]) => {
      for (const element of document.querySelectorAll("button, a[href], input, textarea")) {
        const box = element.getBoundingClientRect();
        // A tap anywhere beside a dialog or a menu closes it: that button is the whole window.
        if (box.width >= width && box.height >= height) continue;
        check(element, box, `control “${nameOf(element)}”`, sides);
      }
      for (const element of document.querySelectorAll(SURFACES)) {
        const box = element.getBoundingClientRect();
        const floats = sides.filter((side) => {
          if (side === "top") return box.top > 0;
          if (side === "bottom") return box.bottom < height;
          return side === "left" ? box.left > 0 : box.right < width;
        });
        check(element, box, `${element.getAttribute("role")} “${nameOf(element)}”`, floats);
      }
      const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const text = texts.currentNode;
        const holder = text.parentElement;
        if (!holder || !text.textContent?.trim() || holder.closest("script, style")) continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        for (const line of range.getClientRects()) {
          check(holder, line, `text “${text.textContent.trim().slice(0, 48)}”`, sides);
        }
      }
    };

    scan(["top", "left", "right"]);
    const scrollers = [...document.querySelectorAll("*")]
      .filter((element) => {
        const { overflowY } = getComputedStyle(element);
        return element.scrollHeight > element.clientHeight + 1 && (overflowY === "auto" || overflowY === "scroll");
      })
      .map((element) => ({ element, top: element.scrollTop }));
    for (const { element } of scrollers) element.scrollTop = element.scrollHeight;
    scan(["top", "bottom", "left", "right"]);
    for (const { element, top } of scrollers) element.scrollTop = top;
    return [...found.values()];
  }, safe);
}

/** The words of the book's page on screen that reach into a safe area, and how many lines show at all. */
async function bookLines(app: DeviceApp, safe: Insets): Promise<{ lines: number; covered: string[] }> {
  const window_ = await app.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  return bookPage(app)
    .locator("body")
    .first()
    .evaluate(
      (body, { insets, size }) => {
        const page = body.ownerDocument;
        const holder = page.defaultView?.frameElement;
        const frame = holder?.getBoundingClientRect();
        // The engine's scroller cuts off the pages before and after, short of the window's edges.
        const view = { left: 0, top: 0, right: size.width, bottom: size.height };
        for (let at: Element | null | undefined = holder; at; ) {
          if (at !== holder && getComputedStyle(at).overflow !== "visible") {
            const box = at.getBoundingClientRect();
            view.left = Math.max(view.left, box.left);
            view.top = Math.max(view.top, box.top);
            view.right = Math.min(view.right, box.right);
            view.bottom = Math.min(view.bottom, box.bottom);
          }
          const root: Node = at.getRootNode();
          at = at.assignedSlot ?? at.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
        }
        const covered: string[] = [];
        let lines = 0;
        const texts = page.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        while (frame && texts.nextNode()) {
          const text = texts.currentNode;
          if (!text.textContent?.trim()) continue;
          const range = page.createRange();
          range.selectNodeContents(text);
          for (const line of range.getClientRects()) {
            const left = Math.max(view.left, frame.left + line.left);
            const right = Math.min(view.right, frame.left + line.right);
            const top = Math.max(view.top, frame.top + line.top);
            const bottom = Math.min(view.bottom, frame.top + line.bottom);
            if (right - left < 1 || bottom - top < 1) continue;
            lines += 1;
            if (
              left < insets.left - 1 ||
              right > size.width - insets.right + 1 ||
              top < insets.top - 1 ||
              bottom > size.height - insets.bottom + 1
            ) {
              const box = [left, top, right, bottom].map(Math.round).join(", ");
              covered.push(`“${text.textContent.trim().slice(0, 48)}” at ${box}`);
            }
          }
        }
        return { lines, covered };
      },
      { insets: safe, size: window_ },
    );
}

/**
 * How far the clock's brightness stands out from the page behind the status
 * bar, 0–255. The clock is in the bar's left half; the page behind it is flat.
 */
function clockContrast(screen: Pixels, bar: { width: number; height: number }): number {
  const scale = screen.width / bar.width;
  const brightness = (x: number, y: number) => {
    const [r, g, b] = screen.at(x, y);
    return 0.299 * r + 0.587 * g + 0.114 * b;
  };
  const page = brightness(Math.round(screen.width / 4), Math.round(bar.height * scale) - 1);
  let contrast = 0;
  for (let y = 0; y < bar.height * scale - 1; y++) {
    // Past the corner, which a screenshot may round off.
    for (let x = Math.round(20 * scale); x < screen.width * 0.3; x++) {
      contrast = Math.max(contrast, Math.abs(brightness(x, y) - page));
    }
  }
  return contrast;
}

/** Enough books for the shelf to scroll at any orientation: small text files. */
function writeShelf(directory: string): string[] {
  return Array.from({ length: 10 }, (_, index) => {
    const file = join(directory, `Shelf Filler ${index + 1}.txt`);
    writeFileSync(file, `Shelf Filler ${index + 1}\n\nA short text.\n`);
    return file;
  });
}

export function safeAreaSuite(phone: TurnablePhone): void {
  describe(`safe areas on ${phone.name}`, () => {
    const books = mkdtempSync(join(tmpdir(), "readaware-safe-areas-"));
    let app: DeviceApp;

    beforeAll(async () => {
      app = await phone.launch({ library: [BOOKS.refactoring.file, ...writeShelf(books)], turns: true });
      const settings = await openPhoneSettings(app, "Appearance");
      await settings.getByRole("button", { name: "Dark", exact: true }).click();
      await closeSettings(app);
      // Enough tags for their dialog to scroll.
      const edit = await editSelectedBook();
      const tags = edit.getByRole("combobox", { name: "Add tags" });
      for (let tag = 1; tag <= 14; tag++) {
        await tags.fill(`tag ${tag}`);
        await tags.press("Enter");
        await expect(edit.getByRole("button", { name: `Remove tag ${tag}`, exact: true })).toBeVisible();
      }
      await edit.getByRole("button", { name: "Save" }).click();
      await expect(edit).toHaveCount(0);
    });
    afterAll(async () => {
      // The next suite finds the phone upright, even when this one could not start.
      await phone.turn("portrait");
      await app?.close();
      rmSync(books, { recursive: true, force: true });
    });

    // A test that stopped halfway leaves its book, dialog or selection: the next one starts from the shelf.
    beforeEach(async () => {
      // A selection has the navigation's place, by which the shelf is told from the reader.
      if (await button("Done").isVisible()) {
        await closeDialogs();
        await button("Done").click();
      }
      await leaveReader(app);
    });

    /** Fails with the name of the screen and what is covered on it, once the screen has come to rest. */
    async function expectClear(screen: string): Promise<void> {
      await expect(async () => {
        assert({ screen, covered: await coveredBySystem(app, await safeAreas(app)) }).toEqual({ screen, covered: [] });
      }).toPass({ timeout: 8_000 });
    }

    async function expectBookClear(): Promise<void> {
      await expect(async () => {
        const { lines, covered } = await bookLines(app, await safeAreas(app));
        assert(covered).toEqual([]);
        assert(lines).toBeGreaterThan(3);
      }).toPass({ timeout: 8_000 });
    }

    /** The top bar shows over the page without covering any of its lines. */
    async function expectBookBelowBar(): Promise<void> {
      await expect(async () => {
        const bar = await app.getByRole("slider", { name: "Reading position" }).boundingBox();
        assert(bar).not.toBeNull();
        const { lines, covered } = await bookLines(app, { ...(await safeAreas(app)), top: bar!.y + bar!.height });
        assert(covered).toEqual([]);
        assert(lines).toBeGreaterThan(3);
      }).toPass({ timeout: 8_000 });
    }

    async function closeDialogs(): Promise<void> {
      const dialogs = app.getByRole("dialog");
      await expect(async () => {
        if ((await dialogs.count()) > 0) await app.keyboard.press("Escape");
        await expect(dialogs).toHaveCount(0, { timeout: 1_000 });
      }).toPass();
    }

    /**
     * Opens one of the reader's panels from its controls. Upright it is a
     * sheet over the page, a dialog; in landscape the phone is wide enough for
     * the tablet's reader, which docks it beside the page.
     */
    async function openPanel(name: string): Promise<Locator> {
      await showReaderControls(app);
      // A dock the reader left open comes back with the controls.
      if ((await button(name).getAttribute("aria-pressed")) !== "true") await button(name).click();
      const sheet = app.getByRole("dialog");
      const dock = app.getByRole("region", { name });
      let opened = sheet;
      await expect(async () => {
        opened = (await sheet.count()) > 0 ? sheet.first() : dock;
        await expect(opened).toBeInViewport({ timeout: 1_000 });
      }).toPass();
      return opened;
    }

    /** Closes a panel: a sheet with Escape, which reaches it from the controls it holds, the chat's page with
     * its way back, a dock with its toggle. */
    async function closePanel(name: string, opened: Locator): Promise<void> {
      if ((await app.getByRole("dialog").count()) > 0) {
        await opened.getByRole("button").first().press("Escape");
        await expect(app.getByRole("dialog")).toHaveCount(0);
        // The controls stepped aside for the sheet and come back on their own.
        await expect(button("Back to shelf")).toBeVisible();
      } else if ((await opened.getByRole("button", { name: "Back to the book" }).count()) > 0) {
        await opened.getByRole("button", { name: "Back to the book" }).click();
        await expect(opened).not.toBeInViewport();
      } else {
        await showReaderControls(app);
        await button(name).click();
        await expect(opened).not.toBeInViewport();
      }
    }

    const button = (name: string): Locator => app.getByRole("button", { name, exact: true }).first();

    /** Selects a book on the shelf; the bar at the bottom says so and holds what can be done with it. */
    async function selectBook(): Promise<void> {
      await openFromMore("Select books");
      // The first one: the bar would cover the last row.
      await coverOf(app, /^Shelf Filler \d+/)
        .first()
        .click();
      await expect(app.getByText("1 selected", { exact: true })).toBeVisible();
    }

    async function editSelectedBook(): Promise<Locator> {
      await selectBook();
      await button("Edit selected books").click();
      const edit = app.getByRole("dialog", { name: /^Edit / });
      await expect(edit).toBeVisible();
      return edit;
    }

    async function openFromMore(name: string): Promise<void> {
      await button("More").click();
      await button(name).click();
    }

    for (const orientation of ["portrait", "landscape"] as const) {
      describe(orientation, () => {
        beforeAll(async () => {
          await phone.turn(orientation);
          await expect(async () => {
            const wide = await app.evaluate(() => window.innerWidth > window.innerHeight);
            assert(wide).toBe(orientation === "landscape");
            const insets = await safeAreas(app);
            // Without the insets every screen would count as clear.
            if (wide) assert(Math.max(insets.left, insets.right)).toBeGreaterThan(20);
            else assert(Math.min(insets.top, insets.bottom)).toBeGreaterThan(20);
          }).toPass();
        });

        test("the page covers the whole screen", async () => {
          await expect(async () => {
            const page = await app.evaluate(() => {
              const body = document.body.getBoundingClientRect();
              return {
                body: [Math.round(body.width), Math.round(body.height)],
                layout: [document.documentElement.clientWidth, document.documentElement.clientHeight],
                // An iPhone states its screen upright however it is held.
                screen: [screen.width, screen.height].sort((a, b) => a - b),
              };
            });
            const expected = orientation === "portrait" ? page.screen : page.screen.toReversed();
            assert(page.body).toEqual(expected);
            assert(page.layout).toEqual(expected);
          }).toPass();
        });

        test.if(orientation === "portrait" || phone.landscapeStatusBar)(
          "the clock is legible over a dark app on a light phone",
          async () => {
            const width = await app.evaluate(() => window.innerWidth);
            const { top } = await safeAreas(app);
            await expect(async () => {
              const screen = readPng(await app.screenshot());
              assert(clockContrast(screen, { width, height: top })).toBeGreaterThan(120);
            }).toPass();
          },
        );

        test("the pages", async () => {
          await goTo(app, "Library");
          await expectClear("the shelf");
          await goTo(app, "Agent");
          await expect(app.getByRole("textbox", { name: "Message" })).toBeVisible();
          await expectClear("Agent");
          await goTo(app, "Notes");
          await expectClear("Notes");
          await openFromMore("Reading stats");
          await expectClear("Reading stats");
          await goTo(app, "Library");
        });

        test.if(orientation === "portrait")("the header stays put from page to page", async () => {
          const measured: { page: string; start: number; gap: number }[] = [];
          // What stands before More: the Agent page finds its conversations from its title.
          const beforeMore = { Library: "Search", Agent: "New conversation", Notes: "Search highlights and notes" };
          for (const page of ["Library", "Agent", "Notes"] as const) {
            await goTo(app, page);
            // The Agent page has an action of its own there; the others must not keep its room.
            if (page === "Agent") await expect(button("New conversation")).toBeVisible();
            else await expect(button("New conversation")).toHaveCount(0);
            const [title, last, more] = [
              await app.getByRole("heading", { name: new RegExp(`^${page}\\b`), level: 1 }).boundingBox(),
              await button(beforeMore[page]).boundingBox(),
              await button("More").boundingBox(),
            ];
            assert([title, last, more]).not.toContain(null);
            measured.push({ page, start: title!.x, gap: Math.round(more!.x - last!.x - last!.width) });
          }
          const [library, agent, notes] = measured;
          assert([agent!.start, notes!.start]).toEqual([library!.start, library!.start]);
          // One gap of the row, 12px for a finger; the room of a gone icon would double it.
          assert(library!.gap).toBeLessThanOrEqual(12);
          assert([agent!.gap, notes!.gap]).toEqual([library!.gap, library!.gap]);
          await goTo(app, "Library");
        });

        test("selected books and their dialog", async () => {
          await selectBook();
          await expectClear("the selection's bar");
          await button("Edit selected books").click();
          const edit = app.getByRole("dialog", { name: /^Edit / });
          await expect(edit).toBeVisible();
          await expectClear("the selected books' dialog");
          await closeDialogs();
          await button("Done").click();
        });

        test("menus and dialogs", async () => {
          await button("More").click();
          await expect(button("Settings")).toBeVisible();
          await expectClear("the More menu");
          await button("Manage tags").click();
          await expect(app.getByRole("dialog", { name: "Tags" })).toBeVisible();
          await expectClear("Manage tags");
          await closeDialogs();

          await button("Search").click();
          await expect(app.getByRole("dialog")).toBeVisible();
          await expectClear("the search palette");
          await closeDialogs();

          // A phone's shelf has no info button: pressing and holding the cover asks for the book's menu.
          await coverOf(app, BOOKS.refactoring.title).click({ button: "right" });
          const info = app.getByRole("menuitem", { name: "Book info" });
          await expect(info).toBeVisible();
          await expectClear("a book's menu");
          await info.click();
          await expect(app.getByRole("dialog", { name: "Book details" })).toBeVisible();
          await expectClear("a book's details");
          await closeDetails(app);
        });

        test("settings", async () => {
          await openFromMore("Settings");
          const settings = phoneSettings(app);
          await expect(settings).toBeVisible();
          await expectClear("the settings' sections");
          const sections = settings.getByRole("navigation", { name: "Settings sections" });
          await sections.getByRole("button", { name: /^General/ }).click();
          const language = settings.getByRole("combobox", { name: "Language" });
          await expect(language).toBeVisible();
          await expectClear("a settings page");
          await language.click();
          await expect(app.getByRole("listbox")).toBeVisible();
          await expectClear("a settings menu");
          await app.keyboard.press("Escape");
          await closeSettings(app);

          await openFromMore("Settings");
          await sections.getByRole("button", { name: /^Data & Sync/ }).click();
          await settings.getByRole("button", { name: "Export", exact: true }).click();
          await expect(app.getByRole("dialog", { name: "Export a backup" })).toBeVisible();
          await expectClear("the backup's dialog");
          await closeDialogs();
        });

        test("a book's text, controls and panels", async () => {
          await openBook(app, BOOKS.refactoring.title);
          await goToChapter3(app);
          await expectBookClear();
          await showReaderControls(app);
          await expectClear("the reader's controls");
          await expectBookBelowBar();
          if (orientation === "portrait") {
            await button("More").click();
            await expect(button("Bookmark this page")).toBeVisible();
            await expectClear("the reader's More menu");
          }
          await button("Bookmark this page").click();
          await expect(app.getByRole("status").filter({ hasText: "Bookmark added" })).toBeVisible();
          await expectClear("a notice over the book");

          for (const panel of ["Table of contents", "Notes", "Reading appearance", "Chat"]) {
            const opened = await openPanel(panel);
            await expectClear(`the reader's ${panel}`);
            await closePanel(panel, opened);
          }

          // The first word of a line: its menu would centre itself past the page's side.
          await selectPassage(app, DILEMMA, "Now");
          await expect(button("Highlight")).toBeVisible();
          await expectClear("a selection's menu");
          await app.keyboard.press("Escape");
          await backToShelf(app);
        });

        test("reading by sentence", async () => {
          await openBook(app, BOOKS.refactoring.title);
          await goToChapter3(app);
          await showReaderControls(app);
          await button("Start reading by sentence or paragraph").click();
          // Its place in the chapter, on a chip in the page's top corner.
          await expect(app.getByText(/^\d+ \/ \d+$/)).toBeVisible();
          await expectClear("reading by sentence");
          await showReaderControls(app);
          await button("Exit reading by sentence or paragraph").click();
          await backToShelf(app);
        });

        test("the end of a book", async () => {
          await openBook(app, BOOKS.refactoring.title);
          await showReaderControls(app);
          const position = app.getByRole("slider", { name: "Reading position" });
          await position.press("End");
          await expect(position).toHaveAttribute("aria-valuetext", /· 100%$/);
          // The jump offers the way back; staying takes the keyboard back to the page.
          await button("Stay here").click();
          await expect(async () => {
            await app.keyboard.press("ArrowRight");
            await expect(button("Back to the book")).toBeVisible({ timeout: 1_500 });
          }).toPass();
          await expectClear("the end of the book");
          await button("Back to the book").click();
          // It fades out with a way to the shelf of its own.
          await expect(button("Back to the book")).toHaveCount(0);
          await backToShelf(app);
        });
      });
    }

    test("a book turned while it is open keeps its text clear", async () => {
      await phone.turn("portrait");
      await openBook(app, BOOKS.refactoring.title);
      await goToChapter3(app);
      for (const orientation of ["landscape", "portrait"] as const) {
        await phone.turn(orientation);
        await expect(async () => {
          assert(await app.evaluate(() => window.innerWidth > window.innerHeight)).toBe(orientation === "landscape");
        }).toPass();
        await expectBookClear();
      }
    });
  });
}
