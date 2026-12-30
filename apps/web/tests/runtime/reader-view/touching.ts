import { getDefaultStore } from "jotai";
import { askAiRequestAtom } from "@/features/ai/state/chat-intent";
import { getPageTurnSettings, type PageTurnSettings } from "@/domain/settings/page-turn-settings";
import { pageTurnSettingsAtom } from "@/state/ui";
import { MARKED_SENTENCE, NOVEL_CHAPTERS, novelFile } from "./books";
import type { TestCase } from "./cases";
import { assert, equal, quiet, until } from "./checks";
import { keys, middleOf, mouse, onScreen, pointsOf } from "./input";
import { MARKED_CFI, mark, storeKeepsMarks } from "./marks";
import { openReader, type Reader } from "./reader";

const openNovel = () => openReader({ file: novelFile() });

const markedMiddle = (reader: Reader) => pointsOf(reader.inPage("opening"), MARKED_SENTENCE).middle;

/** Drag over the marked sentence, end to end. */
async function selectSentence(reader: Reader) {
  const { start, end } = pointsOf(reader.inPage("opening"), MARKED_SENTENCE);
  await mouse.drag(start, end);
  await reader.screen.findByRole("toolbar", { name: "Actions for the selection" });
}

const selectionMenu = (reader: Reader) => reader.screen.queryByRole("toolbar", { name: "Actions for the selection" });
const markMenu = (reader: Reader) => reader.screen.queryByRole("toolbar", { name: "Actions for the mark" });
const selectedInPage = (reader: Reader) => reader.page().getSelection()?.toString() ?? "";

/**
 * Back on the first page, at rest there: the engine says where it is once a
 * turn has landed. The turn away has to land first, or the page not yet left
 * passes for the one come back to.
 */
async function backTo(reader: Reader, place: number, key: string) {
  await until(() => assert(reader.place() !== place, "The first page is not left"));
  await keys.press(key);
  await until(() => equal(reader.place(), place, "place"));
  await until(() => assert(onScreen(reader.inPage("opening")), "The first page is not back"));
}

async function gone(menu: () => HTMLElement | null, what: string) {
  await until(() => assert(!menu(), `${what} is still there`));
}

/** Whether a mark is drawn over the marked sentence, asked as a reader would: a click on it opens its menu. */
async function clickMark(reader: Reader) {
  await mouse.click(markedMiddle(reader));
  await until(() => assert(markMenu(reader), "No mark's menu opened"));
}

export const tapZones = async (settings: Partial<PageTurnSettings>, test: () => Promise<void>) => {
  const store = getDefaultStore();
  const before = getPageTurnSettings();
  store.set(pageTurnSettingsAtom, { ...before, ...settings });
  try {
    await test();
  } finally {
    store.set(pageTurnSettingsAtom, before);
  }
};

export const clickTests: TestCase[] = [
  {
    name: "a click on the page shows the controls and the next one hides them",
    async run() {
      const reader = await openNovel();
      const place = reader.place();
      await mouse.click(reader.inPage("one-p1"));
      await until(() => assert(reader.shell.visible, "The controls did not appear"));
      await mouse.click(reader.inPage("one-p1"));
      await until(() => assert(!reader.shell.visible, "The controls did not leave"));
      equal(reader.place(), place, "place");
    },
  },
  {
    name: "a click beside the text shows the controls too",
    async run() {
      const reader = await openNovel();
      await mouse.click({ x: 500, y: 4 });
      await until(() => assert(reader.shell.visible, "The controls did not appear"));
    },
  },
  {
    name: "a double click takes the word and leaves the controls alone",
    async run() {
      const reader = await openNovel();
      await mouse.click(pointsOf(reader.inPage("opening"), "Ishmael").middle, { count: 2 });
      await reader.screen.findByRole("toolbar", { name: "Actions for the selection" });
      equal(selectedInPage(reader), "Ishmael", "selected text");
      await quiet();
      equal(reader.shell.visible, false, "controls shown");
    },
  },
  {
    name: "a press held long on the page is no click",
    async run() {
      const reader = await openNovel();
      await mouse.press(reader.inPage("one-p1"), 400);
      await quiet();
      equal(reader.shell.visible, false, "controls shown");
    },
  },
  {
    name: "a link of the book goes where it leads, and a button of the book keeps its click",
    async run() {
      const reader = await openNovel();
      await mouse.click(reader.inPage("book-button"));
      await quiet();
      equal(reader.shell.visible, false, "controls shown by the book's button");
      await mouse.click(reader.inPage("chapter-link"));
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.two.href, "chapter"));
      await quiet();
      equal(reader.shell.visible, false, "controls shown by the link");
    },
  },
  {
    name: "a note's reference opens the note over the page, without its number; Escape closes it",
    async run() {
      const reader = await openNovel();
      const place = reader.place();
      await mouse.click(reader.inPage("noteref"));
      const note = await reader.screen.findByRole("dialog", { name: "Footnote" });
      equal(note.textContent, "A note on the name, held at the back.", "note");
      equal(reader.place(), place, "place");
      await keys.press("Escape");
      await gone(() => reader.screen.queryByRole("dialog", { name: "Footnote" }), "the note after Escape");
      equal(reader.shell.visible, false, "controls shown");
    },
  },
  {
    name: "a note kept in its marker opens over the page, and a click beside it closes it",
    async run() {
      const reader = await openNovel();
      await mouse.click(reader.inPage("inline-note"));
      const note = await reader.screen.findByRole("dialog", { name: "Footnote" });
      equal(note.textContent, "An aside kept in the marker itself.", "note");
      await quiet();
      equal(reader.shell.visible, false, "controls shown");
      assert(!reader.screen.queryByRole("dialog", { name: "A whaling ship" }), "The marker opened as an illustration");
      await mouse.click({ x: 500, y: 650 });
      await gone(() => reader.screen.queryByRole("dialog", { name: "Footnote" }), "the note after a click beside it");
    },
  },
  {
    name: "an illustration opens full screen, and closing it leaves the page as it was",
    async run() {
      const reader = await openNovel();
      const place = reader.place();
      await mouse.click(reader.inPage("plate"));
      const viewer = await reader.screen.findByRole("dialog", { name: "A whaling ship" });
      assert(viewer.querySelector('img[alt="A whaling ship"]'), "The illustration is not in the viewer");
      await mouse.wheel({ x: 500, y: 350 }, { y: 200 });
      await quiet();
      equal(reader.place(), place, "place after a wheel over the viewer");
      await keys.press("Escape");
      await gone(() => reader.screen.queryByRole("dialog", { name: "A whaling ship" }), "the viewer after Escape");
      equal(reader.shell.visible, false, "controls shown");
    },
  },
  {
    name: "tap zones turn the page at its sides and leave the middle to the controls",
    run: () =>
      tapZones({ tapZones: "sides" }, async () => {
        const reader = await openNovel();
        const start = reader.place();
        const { y } = middleOf(reader.inPage("one-p1"));
        // In the text, and in the margin beside it: the zones are the reader's sides.
        for (const [right, left] of [
          [760, 240],
          [930, 70],
        ] as const) {
          await mouse.click({ x: right, y });
          await until(() => assert(reader.place() > start, `A click at ${right} did not turn the page`));
          await mouse.click({ x: left, y });
          await until(() => equal(reader.place(), start, `place after a click at ${left}`));
          equal(reader.shell.visible, false, "controls shown");
        }
        await mouse.click({ x: 500, y });
        await until(() => assert(reader.shell.visible, "A click in the middle did not show the controls"));
        // While the controls show, the first click only puts them away.
        await mouse.click({ x: 900, y });
        await until(() => assert(!reader.shell.visible, "The controls did not leave"));
        await quiet();
        equal(reader.place(), start, "place");
      }),
  },
];

export const selectionTests: TestCase[] = [
  {
    name: "a drag over words offers what to do with them, and does not count as a click",
    async run() {
      const reader = await openNovel();
      await selectSentence(reader);
      equal(selectedInPage(reader), MARKED_SENTENCE, "selected text");
      await quiet();
      equal(reader.shell.visible, false, "controls shown");
      assert(selectionMenu(reader), "The menu left by itself");
    },
  },
  {
    name: "a click elsewhere lets the selection go and does nothing else",
    async run() {
      const reader = await openNovel();
      await selectSentence(reader);
      await mouse.click(reader.inPage("one-p1"));
      await gone(() => selectionMenu(reader), "selection menu");
      equal(selectedInPage(reader), "", "selected text");
      await quiet();
      equal(reader.shell.visible, false, "controls shown");
      // The next click is an ordinary one.
      await mouse.click(reader.inPage("one-p1"));
      await until(() => assert(reader.shell.visible, "The controls did not appear"));
    },
  },
  {
    name: "a click beside the page lets the selection go and leaves the controls alone",
    async run() {
      const reader = await openNovel();
      await selectSentence(reader);
      await mouse.click({ x: 500, y: 4 });
      await gone(() => selectionMenu(reader), "selection menu");
      await quiet();
      equal(reader.shell.visible, false, "controls shown");
    },
  },
  {
    name: "Escape lets the selection go",
    async run() {
      const reader = await openNovel();
      await selectSentence(reader);
      await keys.press("Escape");
      await gone(() => selectionMenu(reader), "selection menu");
      equal(selectedInPage(reader), "", "selected text");
    },
  },
  {
    name: "turning the page lets the selection go, and so does ending the reading",
    async run() {
      const reader = await openNovel();
      const start = reader.place();
      await selectSentence(reader);
      await keys.press("ArrowRight");
      await gone(() => selectionMenu(reader), "selection menu after a turn");
      await backTo(reader, start, "ArrowLeft");
      await selectSentence(reader);
      await reader.endReading();
      await gone(() => selectionMenu(reader), "selection menu after the book closed");
    },
  },
  {
    name: "H highlights the selection: it is saved with its place, drawn, and the selection goes",
    async run(native) {
      const store = storeKeepsMarks(native);
      const reader = await openNovel();
      await selectSentence(reader);
      await keys.press("h");
      await gone(() => selectionMenu(reader), "selection menu");
      equal(store.committed.length, 1, "saved marks");
      const [{ type, payload } = { type: "", payload: {} as Record<string, unknown> }] = store.committed;
      equal(
        [type, payload.bookId, payload.anchor, payload.text, payload.style, payload.chapterHref],
        ["highlight.created", reader.bookId, MARKED_CFI, MARKED_SENTENCE, "highlight", NOVEL_CHAPTERS.one.href],
        "saved mark",
      );
      await clickMark(reader);
    },
  },
  {
    name: "U underlines the selection",
    async run(native) {
      const store = storeKeepsMarks(native);
      const reader = await openNovel();
      await selectSentence(reader);
      await keys.press("u");
      await gone(() => selectionMenu(reader), "selection menu");
      equal(store.committed[0]?.payload.style, "underline", "saved style");
    },
  },
  {
    name: "C copies the selection and lets it go",
    async run() {
      const reader = await openNovel();
      const copied: string[] = [];
      // The clipboard belongs to the machine the tests run on; what the reader puts there is what is checked.
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (text: string) => void copied.push(text) },
      });
      try {
        await selectSentence(reader);
        await keys.press("c");
        await gone(() => selectionMenu(reader), "selection menu");
        equal(copied, [MARKED_SENTENCE], "copied text");
      } finally {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    },
  },
  {
    name: "A hands the selection to the chat",
    async run() {
      const reader = await openNovel();
      await selectSentence(reader);
      await keys.press("a");
      await gone(() => selectionMenu(reader), "selection menu");
      const request = getDefaultStore().get(askAiRequestAtom);
      equal(request?.bookId, reader.bookId, "book asked about");
      const attachment = request?.attachment as { text?: string; cfiRange?: string } | undefined;
      equal([attachment?.text, attachment?.cfiRange], [MARKED_SENTENCE, MARKED_CFI], "passage asked about");
    },
  },
  {
    name: "N opens a note on the selection; keys go to the note, and a click on the page saves it",
    async run(native) {
      const store = storeKeepsMarks(native);
      const reader = await openNovel();
      const place = reader.place();
      await selectSentence(reader);
      await keys.press("n");
      const field = await reader.screen.findByRole("textbox", { name: "Your note" });
      assert(!selectionMenu(reader), "The selection menu is still there beside the note");
      await until(() => assert(document.activeElement === field, "The note does not have the keyboard"));
      await keys.type("A name to go by");
      await keys.press("ArrowRight");
      await quiet();
      equal(reader.place(), place, "place after an arrow in the note");
      await mouse.click(reader.inPage("one-p1"));
      await gone(() => reader.screen.queryByRole("textbox", { name: "Your note" }), "the note");
      await until(() => equal(store.committed.length, 1, "saved notes"));
      equal(
        [store.committed[0]!.type, store.committed[0]!.payload.body, store.committed[0]!.payload.anchor],
        ["note.created", "A name to go by", MARKED_CFI],
        "saved note",
      );
      await quiet();
      equal(reader.shell.visible, false, "controls shown");
    },
  },
  {
    name: "Escape saves an open note, and turning the page does",
    async run(native) {
      const store = storeKeepsMarks(native);
      const reader = await openNovel();
      await selectSentence(reader);
      await keys.press("n");
      await reader.screen.findByRole("textbox", { name: "Your note" });
      await keys.type("First");
      await keys.press("Escape");
      await gone(() => reader.screen.queryByRole("textbox", { name: "Your note" }), "the note after Escape");
      await until(() => equal(store.committed.at(-1)?.payload.body, "First", "note"));

      await selectSentence(reader);
      await keys.press("n");
      await reader.screen.findByRole("textbox", { name: "Your note" });
      await keys.type("Second");
      await mouse.wheel({ x: 500, y: 650 }, { y: 120 });
      await gone(() => reader.screen.queryByRole("textbox", { name: "Your note" }), "the note after a turn");
      await until(() => equal(store.committed.at(-1)?.payload.body, "Second", "note"));
    },
  },
];

export const markTests: TestCase[] = [
  {
    name: "a click on a highlight opens its menu there; recoloring it saves the color",
    async run(native) {
      const store = storeKeepsMarks(native, [mark({ id: "h1", type: "highlight" })]);
      const reader = await openNovel();
      await clickMark(reader);
      const at = markMenu(reader)!.getBoundingClientRect();
      const sentence = markedMiddle(reader);
      assert(
        Math.abs(at.top - sentence.y) < 120 && at.left < sentence.x + 200,
        `The menu is at ${at.left}, ${at.top}, far from the mark at ${sentence.x}, ${sentence.y}`,
      );
      await quiet();
      equal(reader.shell.visible, false, "controls shown");
      await mouse.click(reader.screen.getByRole("button", { name: "Recolor green" }));
      await gone(() => markMenu(reader), "mark menu");
      equal(
        store.committed.at(-1),
        { type: "highlight.recolored", payload: { highlightId: "h1", color: "green" } },
        "saved",
      );
    },
  },
  {
    name: "removing a highlight takes it off the page",
    async run(native) {
      const store = storeKeepsMarks(native, [mark({ id: "h1", type: "highlight" })]);
      const reader = await openNovel();
      await clickMark(reader);
      await mouse.click(reader.screen.getByRole("button", { name: /^Remove/ }));
      await gone(() => markMenu(reader), "mark menu");
      equal(store.committed.at(-1)?.type, "highlight.removed", "saved");
      // Where it was, a click is a click on the page again.
      await until(async () => {
        if (!reader.shell.visible) await mouse.click(markedMiddle(reader));
        await quiet(300);
        assert(reader.shell.visible, "The mark still takes the click");
      });
    },
  },
  {
    name: "Escape, a click on the page, a page turn and closing the book each put the mark's menu away",
    async run(native) {
      storeKeepsMarks(native, [mark({ id: "h1", type: "highlight" })]);
      const reader = await openNovel();
      const start = reader.place();
      await clickMark(reader);
      await keys.press("Escape");
      await gone(() => markMenu(reader), "mark menu after Escape");
      await clickMark(reader);
      await mouse.click(reader.inPage("one-p1"));
      await gone(() => markMenu(reader), "mark menu after a click");
      await quiet();
      if (reader.shell.visible) await reader.shell.show(false);
      await clickMark(reader);
      await keys.press("ArrowRight");
      await gone(() => markMenu(reader), "mark menu after a turn");
      await backTo(reader, start, "ArrowLeft");
      await clickMark(reader);
      await reader.endReading();
      await gone(() => markMenu(reader), "mark menu after the book closed");
    },
  },
  {
    name: "a click on a noted passage opens its note, not the mark's menu; Escape closes it, wherever the keyboard was left",
    async run(native) {
      storeKeepsMarks(native, [
        mark({ id: "h1", type: "highlight" }),
        mark({ id: "n1", type: "note", content: "The name he goes by" }),
      ]);
      const reader = await openNovel();
      await mouse.click(markedMiddle(reader));
      await reader.screen.findByText("The name he goes by");
      assert(!markMenu(reader), "The mark's menu opened too");
      await quiet();
      equal(reader.shell.visible, false, "controls shown");
      // A press on the note's words takes the keyboard out of the card's field.
      await mouse.click(reader.screen.getByText("The name he goes by"));
      await keys.press("Escape");
      await gone(() => reader.screen.queryByText("The name he goes by"), "the note after Escape");
    },
  },
  {
    name: "a drag over marked words selects them; only a click on them opens the mark's menu",
    async run(native) {
      storeKeepsMarks(native, [mark({ id: "h1", type: "highlight" })]);
      const reader = await openNovel();
      await clickMark(reader);
      await mouse.click(reader.inPage("one-p1"));
      await gone(() => markMenu(reader), "the mark's menu");
      await selectSentence(reader);
      await quiet();
      assert(selectionMenu(reader), "The selection's menu left");
      assert(!markMenu(reader), "The mark's menu opened over the selection");
      equal(selectedInPage(reader), MARKED_SENTENCE, "selected text");
      // A click on them now lets the selection go, as it would anywhere; the next is the mark's.
      await mouse.click(markedMiddle(reader));
      await gone(() => selectionMenu(reader), "the selection's menu");
      await quiet();
      assert(!markMenu(reader), "The mark's menu opened with the click that let the selection go");
      await clickMark(reader);
    },
  },
  {
    name: "a mark further on is drawn when its chapter opens",
    async run(native) {
      storeKeepsMarks(native, [mark({ id: "h1", type: "highlight" })]);
      const reader = await openNovel();
      const start = reader.place();
      await keys.press("]");
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.two.href, "chapter"));
      await backTo(reader, start, "[");
      await clickMark(reader);
    },
  },
];
