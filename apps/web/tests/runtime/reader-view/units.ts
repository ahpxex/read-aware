/** Reading by sentence or paragraph, as the bundled plugin defines the units. */
import { getDefaultStore } from "jotai";
import { askAiRequestAtom } from "@/features/ai/state/chat-intent";
import type { RegisteredReaderMode } from "@/features/plugins/lib/plugin-types";
import { registerReaderModeContribution } from "@/features/plugins/state/contributions";
import { readerPanelIntentAtom } from "@/features/reader/state/panel-intent";
import { parseBookFile } from "@/features/reader/lib/parse-book";
import { readTextUnitModeSettings, updateTextUnitModeSettings } from "@/features/reader/lib/text-unit-mode-state";
import { MARKED_SENTENCE, NOVEL_CHAPTERS, novelFile } from "./books";
import type { TestCase } from "./cases";
import { assert, equal, quiet, until } from "./checks";
import { keys, middleOf, mouse, pointsOf } from "./input";
import { storeKeepsMarks } from "./marks";
import { openReader, type OpenOptions, type Reader } from "./reader";
import { sentenceReaderCopy, sentenceReaderUnits } from "../../../../../plugins/sentence-reader/src/copy";
import { segmentTextUnits } from "../../../../../plugins/sentence-reader/src/segment";

let count = 0;
let registered: ReturnType<typeof registerReaderModeContribution> | undefined;

/** The plugin's mode, installed; each time under settings of its own. */
export function sentenceMode(): RegisteredReaderMode {
  registered?.dispose();
  const pluginId = `sentence-reader-${++count}`;
  const mode: RegisteredReaderMode = {
    id: "guided-reading",
    key: `${pluginId}:guided-reading`,
    pluginId,
    pluginName: "Sentence Reader",
    kind: "text-unit-navigator",
    icon: "rows",
    defaultUnitId: "sentence",
    units: sentenceReaderUnits,
    copy: sentenceReaderCopy,
    segmentText: segmentTextUnits,
  };
  registered = registerReaderModeContribution(mode);
  return mode;
}

export type ModeSettings = Parameters<typeof updateTextUnitModeSettings>[1];

/** The novel read sentence by sentence, resting on its first one. */
export async function readBySentence(settings: ModeSettings = {}, options: OpenOptions = {}) {
  const mode = sentenceMode();
  await updateTextUnitModeSettings(mode.key, settings);
  const reader = await openReader({
    ...(options.content ? {} : { file: novelFile() }),
    ...options,
    mode,
  });
  return { reader, mode };
}

export const chip = (reader: Reader) => reader.screen.queryByLabelText(/^Position in chapter: /);
const bar = (reader: Reader) => reader.screen.queryByRole("toolbar", { name: "Read by sentence or paragraph" });

/** Which unit of the chapter the reader rests on, from 1, as the readout says. */
export function unit(reader: Reader): number {
  const readout = chip(reader);
  assert(readout, "The place in the chapter is not shown");
  return Number(readout.textContent!.split("/")[0]);
}
export const restsOn = (reader: Reader, expected: number, what: string) =>
  until(() => equal(unit(reader), expected, `sentence after ${what}`));

/** The reader at rest on the chapter's `at`th sentence. */
async function goTo(reader: Reader, at: number) {
  await until(() => unit(reader));
  while (unit(reader) < at) {
    const next = unit(reader) + 1;
    await mouse.click(reader.screen.getByRole("button", { name: "Next sentence" }));
    await restsOn(reader, next, "Next sentence");
  }
}
/** "Call me Ishmael." is the second sentence, after the chapter's title. */
const ISHMAEL = 2;

const sentenceMenu = (reader: Reader) => reader.screen.queryByRole("toolbar", { name: "Actions for the selection" });

export const unitTests: TestCase[] = [
  {
    name: "the mode shows its bar and the place in the chapter while it is on, and neither when it is off",
    async run() {
      const { reader } = await readBySentence();
      await until(() => assert(bar(reader) && chip(reader), "The mode's controls are missing"));
      await reader.setMode(false);
      await until(() => assert(!bar(reader) && !chip(reader), "The mode's controls stay with it off"));
      await quiet();
      await reader.setMode(true);
      await until(() => assert(bar(reader) && chip(reader), "The mode's controls did not come back"));
      // A book it cannot run on, though it is on for it.
      await reader.set({ textUnitModeSupport: "unsupported" });
      await until(() => assert(!bar(reader) && !chip(reader), "The mode's controls stay on a book without text"));
    },
  },
  {
    name: "a book still opening shows none of the mode's controls",
    async run() {
      let deliver!: () => void;
      const content = new Promise<void>((resolve) => (deliver = resolve))
        .then(() => parseBookFile(novelFile()))
        .then((book) => ({ book, contentVersion: "slow", provider: null }));
      const { reader } = await readBySentence({}, { content, opening: true });
      try {
        await quiet();
        assert(!bar(reader), "The bar stands over a book that is not open");
      } finally {
        // The reader cannot be put away while its book is still on its way.
        deliver();
      }
      await until(() => assert(bar(reader), "The bar is missing from the open book"));
    },
  },
  {
    name: "each way of stepping moves one sentence and tells the workspace, which puts its controls away",
    async run() {
      const { reader } = await readBySentence({ tapToAdvance: true });
      await until(() => equal(unit(reader), 1, "first sentence"));
      const page = () => middleOf(reader.inPage("one-p1"));
      const next = [
        ["the Next button", () => mouse.click(reader.screen.getByRole("button", { name: "Next sentence" }))],
        ["the down arrow", () => keys.press("ArrowDown")],
        ["a click on the page", () => mouse.click(page())],
        ["a click beside the page", () => mouse.click({ x: 500, y: 4 })],
      ] as const;
      for (const [index, [what, act]] of next.entries()) {
        const steps = reader.told.unitSteps;
        await act();
        await restsOn(reader, index + 2, what);
        await until(() => equal(reader.told.unitSteps, steps + 1, `steps told of after ${what}`));
      }
      await keys.press("ArrowUp");
      await restsOn(reader, next.length, "the up arrow");
      await mouse.click(reader.screen.getByRole("button", { name: "Previous sentence" }));
      await restsOn(reader, next.length - 1, "the Previous button");
    },
  },
  {
    name: "a click with the controls up only puts them away, and the next one steps",
    async run() {
      const { reader } = await readBySentence();
      await goTo(reader, 3);
      for (const [where, point] of [
        ["on the page", () => middleOf(reader.inPage("one-p1"))],
        ["beside the page", () => ({ x: 500, y: 4 })],
      ] as const) {
        const before = unit(reader);
        await reader.shell.show(true);
        await mouse.click(point());
        await until(() => equal(reader.shell.visible, false, `controls shown after a click ${where}`));
        await quiet();
        equal(unit(reader), before, `sentence after a click ${where}`);
        await mouse.click(point());
        await restsOn(reader, before + 1, `the next click ${where}`);
        equal(reader.shell.visible, false, "controls shown");
      }
    },
  },
  {
    name: "with a tap not advancing, a click on the page shows the controls as ever",
    async run() {
      const { reader } = await readBySentence({ tapToAdvance: false });
      await goTo(reader, ISHMAEL);
      await mouse.click(reader.inPage("one-p1"));
      await until(() => assert(reader.shell.visible, "The controls did not appear"));
      await reader.shell.show(false);
      await mouse.click({ x: 500, y: 4 });
      await until(() => assert(reader.shell.visible, "The controls did not appear beside the page"));
      equal(unit(reader), ISHMAEL, "sentence");
    },
  },
  {
    name: "the wheel steps where the reader asked it to, and turns the page where not",
    async run() {
      const { reader } = await readBySentence({ scrollToStep: true });
      await until(() => equal(unit(reader), 1, "first sentence"));
      const place = reader.place();
      await mouse.wheel({ x: 500, y: 350 }, { y: 120 });
      await restsOn(reader, 2, "a wheel notch down");
      await quiet();
      await mouse.wheel({ x: 500, y: 350 }, { y: -120 });
      await restsOn(reader, 1, "a wheel notch up");
      equal(reader.place(), place, "place");
      await reader.unmount();

      const { reader: turning } = await readBySentence({ scrollToStep: false });
      await until(() => equal(unit(turning), 1, "first sentence"));
      const start = turning.place();
      await mouse.wheel({ x: 500, y: 350 }, { y: 120 });
      await until(() => assert(turning.place() > start, "The wheel did not turn the page"));
      equal(unit(turning), 1, "sentence after a turned page");
    },
  },
  {
    name: "on a page turned to by hand, Back to current sentence returns to the one left",
    async run() {
      const { reader } = await readBySentence();
      await goTo(reader, 3);
      const start = reader.place();
      await keys.press("ArrowRight");
      await until(() => assert(reader.place() > start, "The page did not turn"));
      await mouse.click(reader.screen.getByRole("button", { name: "Back to current sentence" }));
      await until(() => equal(reader.place(), start, "place"));
      equal(unit(reader), 3, "sentence");
    },
  },
  {
    name: "Escape and the bar's button leave the mode, Escape letting a selection go first",
    async run() {
      const { reader } = await readBySentence();
      await until(() => unit(reader));
      const { start, end } = pointsOf(reader.inPage("one-p1"), "The river ran");
      await mouse.drag(start, end);
      await reader.screen.findByRole("toolbar", { name: "Actions for the selection" });
      await keys.press("Escape");
      await until(() => assert(!sentenceMenu(reader), "The selection stays"));
      equal(reader.told.modeExits, 0, "times the mode was left");
      await keys.press("Escape");
      await until(() => assert(!bar(reader), "The mode stays on"));
      await reader.setMode(true);
      await until(() => assert(bar(reader), "The mode did not come back"));
      await mouse.click(reader.screen.getByRole("button", { name: "Exit reading by sentence or paragraph" }));
      await until(() => assert(!bar(reader), "The mode stays on"));
    },
  },
  {
    name: "a click on the current sentence opens its menu there, and a second one closes it",
    async run() {
      const { reader } = await readBySentence();
      await goTo(reader, ISHMAEL);
      const at = pointsOf(reader.inPage("opening"), MARKED_SENTENCE).middle;
      await mouse.click(at);
      await until(() => assert(sentenceMenu(reader), "No menu opened on the sentence"));
      const box = sentenceMenu(reader)!.getBoundingClientRect();
      assert(
        Math.abs(box.left + box.width / 2 - at.x) < 250 && Math.abs(box.top - at.y) < 120,
        "The menu is elsewhere",
      );
      equal(unit(reader), ISHMAEL, "sentence");
      await mouse.click(at);
      await until(() => assert(!sentenceMenu(reader), "The menu stays after a second click"));
      equal(reader.shell.visible, false, "controls shown");
    },
  },
  {
    name: "stepping on puts away what was open for the sentence left: its menu and a note",
    async run() {
      const { reader } = await readBySentence();
      await goTo(reader, ISHMAEL);
      await mouse.click(pointsOf(reader.inPage("opening"), MARKED_SENTENCE).middle);
      await until(() => assert(sentenceMenu(reader), "No menu opened on the sentence"));
      await keys.press("ArrowDown");
      await until(() => assert(!sentenceMenu(reader), "The menu of the sentence left stays"));

      await mouse.click(reader.inPage("noteref"));
      await reader.screen.findByRole("dialog", { name: "Footnote" });
      reader.page().defaultView!.focus();
      await keys.press("ArrowDown");
      await until(() => assert(!reader.screen.queryByRole("dialog", { name: "Footnote" }), "The note stays"));
    },
  },
  {
    name: "a selection takes over from the sentence's menu",
    async run() {
      const { reader } = await readBySentence();
      await goTo(reader, ISHMAEL);
      await mouse.click(pointsOf(reader.inPage("opening"), MARKED_SENTENCE).middle);
      await until(() => assert(sentenceMenu(reader), "No menu opened on the sentence"));
      const { start, end } = pointsOf(reader.inPage("one-p1"), "The river ran");
      await mouse.drag(start, end);
      await until(() => equal(reader.page().getSelection()?.toString(), "The river ran", "selected text"));
      await until(() =>
        equal(reader.screen.getAllByRole("toolbar", { name: "Actions for the selection" }).length, 1, "menus"),
      );
      await keys.press("Escape");
      await until(() => assert(!sentenceMenu(reader), "The sentence's menu came back with the selection gone"));
    },
  },
  {
    name: "the marking keys and the sentence's menu mark the current sentence",
    async run(native) {
      const store = storeKeepsMarks(native);
      const { reader } = await readBySentence();
      await goTo(reader, ISHMAEL);
      await keys.press("h");
      await until(() => equal(store.committed.length, 1, "saved marks"));
      equal(
        [store.committed[0]!.type, store.committed[0]!.payload.text, store.committed[0]!.payload.style],
        ["highlight.created", MARKED_SENTENCE, "highlight"],
        "saved mark",
      );
      await goTo(reader, ISHMAEL + 1);
      await keys.press("u");
      await until(() => equal(store.committed.length, 2, "saved marks"));
      equal(store.committed[1]!.payload.style, "underline", "saved style");
      equal(unit(reader), ISHMAEL + 1, "sentence");
    },
  },
  {
    name: "N writes a note on the current sentence and A asks about it",
    async run(native) {
      const store = storeKeepsMarks(native);
      const { reader } = await readBySentence();
      await goTo(reader, ISHMAEL);
      await keys.press("n");
      await reader.screen.findByRole("textbox", { name: "Your note" });
      await keys.type("A name");
      await keys.press("Escape");
      await until(() =>
        equal(
          [store.committed[0]?.type, store.committed[0]?.payload.quotedText, store.committed[0]?.payload.body],
          ["note.created", MARKED_SENTENCE, "A name"],
          "saved note",
        ),
      );
      await until(() => assert(!reader.screen.queryByRole("textbox", { name: "Your note" }), "The note stays"));
      getDefaultStore().set(askAiRequestAtom, null);
      await keys.press("a");
      await until(() => {
        const attachment = getDefaultStore().get(askAiRequestAtom)?.attachment as { text?: string } | undefined;
        equal(attachment?.text, MARKED_SENTENCE, "passage asked about");
      });
    },
  },
  {
    name: "the bar's paragraph switch changes the step and is remembered for the mode",
    async run() {
      const { reader, mode } = await readBySentence();
      await goTo(reader, 5);
      const sentences = Number(chip(reader)!.textContent!.split("/")[1]);
      await mouse.click(reader.screen.getByRole("button", { name: "Paragraph mode" }));
      await reader.screen.findByRole("button", { name: "Next paragraph" });
      await until(() =>
        assert(Number(chip(reader)!.textContent!.split("/")[1]) < sentences, "It still counts sentences"),
      );
      equal(readTextUnitModeSettings(mode.key).unitId, "paragraph", "remembered step");
      await mouse.click(reader.screen.getByRole("button", { name: "Paragraph mode" }));
      await reader.screen.findByRole("button", { name: "Next sentence" });
      equal(readTextUnitModeSettings(mode.key).unitId, "sentence", "remembered step");
    },
  },
  {
    name: "the bar opens the reader's panels",
    async run() {
      const { reader } = await readBySentence();
      await until(() => assert(bar(reader), "The mode's bar is missing"));
      const store = getDefaultStore();
      for (const [name, panel] of [
        ["Table of contents", "toc"],
        ["Chat", "chat"],
      ] as const) {
        store.set(readerPanelIntentAtom, null);
        await mouse.click(reader.screen.getByRole("button", { name }));
        await until(() => equal(store.get(readerPanelIntentAtom)?.panel, panel, "panel asked for"));
        equal(store.get(readerPanelIntentAtom)?.bookId, reader.bookId, "book");
      }
    },
  },
  {
    name: "stepping past either end of a chapter reads on in the one beside it",
    async run() {
      const { reader } = await readBySentence();
      await until(() => unit(reader));
      await reader.set({ chapterNavigationRequest: { href: NOVEL_CHAPTERS.three.href, requestId: 1 } });
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.three.href, "chapter"));
      // The chapter's title, where its page starts, and back past it.
      await keys.press("ArrowDown");
      await restsOn(reader, 1, "the first step in the chapter");
      await keys.press("ArrowUp");
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.two.href, "chapter"));
      await until(() => {
        const [at, total] = chip(reader)?.textContent?.split("/").map(Number) ?? [];
        assert(at !== undefined && at === total, `At ${at} of ${total}, not the last sentence`);
      });
      await keys.press("ArrowDown");
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.three.href, "chapter"));
      await restsOn(reader, 1, "stepping on into the next chapter");
    },
  },
];
