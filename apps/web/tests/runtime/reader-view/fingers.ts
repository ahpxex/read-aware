/** The reader on a touch screen: a phone, and an iPhone for what only iOS does. */
import { getDefaultStore } from "jotai";
import { readerPanelIntentAtom } from "@/features/reader/state/panel-intent";
import { getFixedLayoutViews } from "@/domain/reading-zoom";
import { localKV } from "@/platform/local-store";
import { VOLUME_STEP_EVENT } from "@/platform/volume-keys";
import { MARKED_SENTENCE, NOVEL_CHAPTERS, novelFile } from "./books";
import type { TestCase } from "./cases";
import { assert, equal, quiet, until } from "./checks";
import { finger, middleOf, pointsOf, rangeOf } from "./input";
import { mark, storeKeepsMarks } from "./marks";
import { openComic, sheet } from "./pages";
import { openReader, type Reader } from "./reader";
import { tapZones } from "./touching";
import { readBySentence, restsOn, unit } from "./units";

const openNovel = () => openReader({ file: novelFile() });

const holdMenu = (reader: Reader) => reader.screen.queryByRole("toolbar", { name: "Read by sentence or paragraph" });
const action = (reader: Reader, name: string) => reader.screen.getByRole("button", { name });

/** A finger held on the page until the menu opens, still down. */
async function holdOpen(reader: Reader, target: Element) {
  await finger.hold(target, 600);
  await until(() => assert(holdMenu(reader), "Holding the page opened no menu"));
}

/** A swipe over the middle of the page, `by` pixels to the side. */
const swipe = (by: number) => finger.swipe({ x: 200 - by / 2, y: 500 }, { x: 200 + by / 2, y: 500 });

export const touchTests: TestCase[] = [
  {
    name: "a tap shows the controls at once, and the next one hides them",
    async run() {
      const reader = await openNovel();
      // The second of two quick taps finds the controls up: nothing waited for it.
      await finger.tap(reader.inPage("one-p1"));
      await until(() => assert(reader.shell.visible, "The controls did not appear"));
      await finger.tap(reader.inPage("one-p1"));
      await until(() => assert(!reader.shell.visible, "The controls did not leave"));
    },
  },
  {
    name: "a swipe turns the page the way it is pushed, and is no tap",
    async run() {
      const reader = await openNovel();
      const start = reader.place();
      await swipe(-200);
      await until(() => assert(reader.place() > start, "The swipe did not turn the page"));
      await quiet();
      await swipe(200);
      await until(() => equal(reader.place(), start, "place"));
      equal(reader.shell.visible, false, "controls shown");
    },
  },
  {
    name: "a swipe past the last page opens the end of the book",
    async run() {
      const reader = await openNovel();
      await reader.set({ chapterNavigationRequest: { href: NOVEL_CHAPTERS.three.href, requestId: 1 } });
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.three.href, "chapter"));
      await quiet();
      await swipe(200);
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.two.href, "chapter"));
      assert(!reader.screen.queryByRole("button", { name: "Back to the book" }), "A swipe back ended the book");
      await quiet();
      await swipe(-200);
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.three.href, "chapter"));
      await quiet();
      await swipe(-200);
      await reader.screen.findByRole("button", { name: "Back to the book" });
    },
  },
  {
    name: "in a scrolled book a pull past the end of a chapter opens the next one",
    async run() {
      const reader = await openReader({ file: novelFile(), settings: { readingMode: "scroll" } });
      await reader.set({ chapterNavigationRequest: { href: NOVEL_CHAPTERS.three.href, requestId: 1 } });
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.three.href, "chapter"));
      await quiet();
      await finger.swipe({ x: 200, y: 200 }, { x: 200, y: 600 }, { steps: 10 });
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.two.href, "chapter"));
    },
  },
  {
    name: "words chosen with the system's handles get the reader's menu once they rest, and lose it with the choice",
    async run() {
      const reader = await openNovel();
      // The long press and its handles are the platform's, which a headless
      // browser has none of: the selection they make is made here.
      const selection = reader.page().getSelection()!;
      selection.removeAllRanges();
      selection.addRange(rangeOf(reader.inPage("opening"), MARKED_SENTENCE));
      await reader.screen.findByRole("toolbar", { name: "Actions for the selection" });
      selection.removeAllRanges();
      await until(() =>
        assert(!reader.screen.queryByRole("toolbar", { name: "Actions for the selection" }), "The menu stays"),
      );
    },
  },
  {
    name: "a note on a phone opens as a sheet with the passage in it",
    async run(native) {
      storeKeepsMarks(native, [mark({ id: "n1", type: "note", content: "The name he goes by" })]);
      const reader = await openNovel();
      await finger.tap(pointsOf(reader.inPage("opening"), MARKED_SENTENCE).middle);
      await reader.screen.findByText("The name he goes by");
      const sheet = await reader.screen.findByRole("dialog");
      assert(sheet.textContent?.includes(MARKED_SENTENCE), "The passage is not in the sheet");
    },
  },
  {
    name: "a comic turns by a swipe, and a pinch zooms it and is remembered",
    async run() {
      const reader = await openComic();
      const start = reader.place();
      await swipe(-200);
      await until(() => assert(reader.place() > start, "The swipe did not turn the page"));
      await swipe(200);
      await until(() => equal(reader.place(), start, "place"));
      await quiet();
      const fit = sheet(reader);
      await finger.pinch({ x: 200, y: 380 }, 100, 200);
      await until(() => assert(sheet(reader).width > fit.width * 1.8, "The pinch did not zoom the page"));
      await until(() => {
        const factor = getFixedLayoutViews()[reader.bookId]?.factor ?? 1;
        assert(Math.abs(factor - sheet(reader).width / fit.width) < 0.05, `Remembered ${factor}`);
      });
      equal(reader.place(), start, "place after the pinch");
      // Zoomed, a swipe drags the page about rather than turning it.
      await swipe(-120);
      await quiet();
      equal(reader.place(), start, "place after a swipe over the zoomed page");
    },
  },
  {
    name: "the volume keys turn the page where the reader gave them to it, and step while reading by sentence",
    async run() {
      // The shell hands a captured press to the page as this event.
      const press = (detail: "next" | "prev") => window.dispatchEvent(new CustomEvent(VOLUME_STEP_EVENT, { detail }));
      const reader = await openNovel();
      const start = reader.place();
      press("next");
      await quiet();
      equal(reader.place(), start, "place with the keys left to the volume");
      await tapZones({ volumeKeys: true }, async () => {
        await quiet();
        press("next");
        await until(() => assert(reader.place() > start, "Volume down did not turn the page"));
        await quiet();
        press("prev");
        await until(() => equal(reader.place(), start, "place"));
        await reader.unmount();
        const { reader: stepping } = await readBySentence();
        await restsOn(stepping, 1, "opening");
        const place = stepping.place();
        press("next");
        await restsOn(stepping, 2, "volume down");
        press("prev");
        await restsOn(stepping, 1, "volume up");
        await quiet();
        equal(stepping.place(), place, "place after stepping");
      });
    },
  },
  {
    name: "reading by sentence introduces its menu once on a device",
    async run() {
      localKV.removeItem("read-aware-hold-menu-hint");
      const { reader } = await readBySentence();
      const hint = () => reader.screen.queryByText(/^Press and hold the page to open actions/);
      await until(() => assert(hint(), "The menu was not introduced"));
      await reader.unmount();
      const { reader: again } = await readBySentence();
      await until(() => unit(again));
      await quiet();
      assert(!again.screen.queryByText(/^Press and hold the page to open actions/), "It was introduced again");
    },
  },
  {
    name: "a tap on the page steps to the next sentence, and there is no bar over the page",
    async run() {
      const { reader } = await readBySentence();
      await restsOn(reader, 1, "opening");
      assert(!holdMenu(reader), "The desktop's bar stands on the phone");
      await finger.tap(reader.inPage("one-p1"));
      await restsOn(reader, 2, "a tap");
    },
  },
  {
    name: "a finger held on the page opens the sentence's menu; lifted in place it stays for a tap",
    async run(native) {
      const store = storeKeepsMarks(native);
      const { reader } = await readBySentence();
      await finger.tap(reader.inPage("one-p1"));
      await restsOn(reader, 2, "a tap");
      await holdOpen(reader, reader.inPage("one-p1"));
      await finger.lift();
      await quiet();
      assert(holdMenu(reader), "The menu left with the finger");
      equal(unit(reader), 2, "sentence");
      await finger.tap(action(reader, "Highlight"));
      await until(() => equal(store.committed[0]?.payload.text, MARKED_SENTENCE, "marked sentence"));
      await until(() => assert(!holdMenu(reader), "The menu stays after its action"));
    },
  },
  {
    name: "a finger that moves off before it has rested opens no menu",
    async run() {
      const { reader } = await readBySentence();
      const { x, y } = middleOf(reader.inPage("one-p1"));
      await finger.hold({ x, y }, 50);
      await finger.slide([{ x, y: y + 40 }]);
      // Longer than a hold takes, the finger still down.
      await quiet(700);
      assert(!holdMenu(reader), "The menu opened under a moving finger");
      await finger.lift();
    },
  },
  {
    name: "sliding from the held finger onto an action and lifting runs it; lifting elsewhere runs nothing",
    async run(native) {
      const store = storeKeepsMarks(native);
      const { reader } = await readBySentence();
      const place = reader.place();
      await holdOpen(reader, reader.inPage("one-p1"));
      const { x, y } = middleOf(reader.inPage("one-p1"));
      await finger.slide([{ x: x - 40, y: y + 120 }]);
      await finger.lift();
      await until(() => assert(!holdMenu(reader), "The menu stays after a slide elsewhere"));
      equal(store.committed, [], "saved marks");

      await holdOpen(reader, reader.inPage("one-p1"));
      await finger.slide([action(reader, "Underline")]);
      await finger.lift();
      await until(() => equal(store.committed[0]?.payload.style, "underline", "saved style"));
      await until(() => assert(!holdMenu(reader), "The menu stays after its action"));
      await quiet();
      equal([reader.place(), unit(reader)], [place, 1], "place and sentence after the slides");
    },
  },
  {
    name: "a tap on the current sentence opens its menu, and a tap on the page then only closes it",
    async run() {
      const { reader } = await readBySentence();
      await finger.tap(reader.inPage("one-p1"));
      await restsOn(reader, 2, "a tap");
      const sentence = pointsOf(reader.inPage("opening"), MARKED_SENTENCE).middle;
      await finger.tap(sentence);
      await until(() => assert(holdMenu(reader), "No menu opened on the sentence"));
      await finger.tap(reader.inPage("one-p1"));
      await until(() => assert(!holdMenu(reader), "The menu stays"));
      await quiet();
      equal([unit(reader), reader.shell.visible], [2, false], "sentence and controls");
    },
  },
  {
    name: "what does not fit the row is behind More: the panels, the step and the way out",
    async run() {
      const { reader } = await readBySentence();
      await holdOpen(reader, reader.inPage("one-p1"));
      await finger.lift();
      await finger.tap(action(reader, "More actions"));
      getDefaultStore().set(readerPanelIntentAtom, null);
      await finger.tap(await reader.screen.findByRole("menuitem", { name: "Table of contents" }));
      await until(() => equal(getDefaultStore().get(readerPanelIntentAtom)?.panel, "toc", "panel asked for"));
      assert(!holdMenu(reader), "The menu stays after its action");
    },
  },
  {
    name: "where a swipe steps, it steps once and the page stays",
    async run() {
      const { reader } = await readBySentence({ scrollToStep: true });
      await restsOn(reader, 1, "opening");
      await finger.swipe({ x: 200, y: 600 }, { x: 200, y: 300 }, { steps: 10 });
      await restsOn(reader, 2, "a swipe up");
      await finger.swipe({ x: 200, y: 300 }, { x: 200, y: 600 }, { steps: 10 });
      await restsOn(reader, 1, "a swipe down");
    },
  },
];

export const iosTests: TestCase[] = [
  {
    name: "chosen words keep the reader's menu and a highlight of its own, with the system's selection gone",
    async run() {
      const reader = await openNovel();
      const selection = reader.page().getSelection()!;
      selection.removeAllRanges();
      selection.addRange(rangeOf(reader.inPage("opening"), MARKED_SENTENCE));
      await reader.screen.findByRole("toolbar", { name: "Actions for the selection" });
      equal(reader.page().getSelection()!.toString(), "", "the system's selection");
      const words = pointsOf(reader.inPage("opening"), MARKED_SENTENCE).middle;
      // Drawn over the page for the eye alone, so it has no role: found by where it is.
      const drawn = () =>
        Array.from(document.querySelectorAll('[aria-hidden="true"] > div')).some((element) => {
          const box = element.getBoundingClientRect();
          return (
            box.width > 20 &&
            box.height < 60 &&
            box.left <= words.x &&
            box.right >= words.x &&
            box.top <= words.y &&
            box.bottom >= words.y
          );
        });
      assert(drawn(), "The words are not highlighted");
      await finger.tap(reader.inPage("one-p1"));
      await until(() => assert(!drawn(), "The highlight stays with the selection gone"));
    },
  },
];
