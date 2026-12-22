import { getDefaultStore } from "jotai";
import { askAiRequestAtom } from "@/features/ai/state/chat-intent";
import { MARKED_SENTENCE, NOVEL_CHAPTERS, novelFile } from "./books";
import type { TestCase } from "./cases";
import { assert, equal, quiet, until } from "./checks";
import { keys, mouse, onScreen } from "./input";
import { mark, storeKeepsMarks } from "./marks";
import { openReader, type OpenOptions, type Reader } from "./reader";

const MIDDLE = { x: 500, y: 350 };

/** The novel open on its last page. */
async function atTheEnd(options: OpenOptions = {}): Promise<Reader> {
  const reader = await openReader({ file: novelFile(), ...options });
  await reader.set({ chapterNavigationRequest: { href: NOVEL_CHAPTERS.three.href, requestId: 1 } });
  await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.three.href, "chapter"));
  await until(() => assert(onScreen(reader.inPage("last")), "The last page is not shown"));
  return reader;
}

const backToBook = (reader: Reader) => reader.screen.queryByRole("button", { name: "Back to the book" });

async function finishes(reader: Reader, act: () => Promise<void>, what: string) {
  await act();
  await until(() => assert(backToBook(reader), `${what} on the last page did not open the end of the book`));
}

async function leave(reader: Reader) {
  await until(() => assert(!backToBook(reader), "The end of the book is still there"));
}

const withMotion = async (test: () => Promise<void>) => {
  document.documentElement.dataset.motion = "full";
  try {
    await test();
  } finally {
    document.documentElement.dataset.motion = "reduced";
  }
};

export const completionTests: TestCase[] = [
  {
    name: "seeing the last page is not finishing it; reading on from it opens the end of the book",
    async run() {
      const reader = await atTheEnd();
      await quiet();
      assert(!backToBook(reader), "The last page opened the end of the book by itself");
      for (const [what, act] of [
        ["the right arrow", () => keys.press("ArrowRight")],
        ["the down arrow", () => keys.press("ArrowDown")],
        ["the wheel", () => mouse.wheel(MIDDLE, { y: 120 })],
        ["a swipe to the side", () => mouse.wheel(MIDDLE, { x: 120 })],
        ["the Next page button", () => mouse.click(reader.screen.getByRole("button", { name: "Next page" }))],
      ] as const) {
        await finishes(reader, act, what);
        const place = reader.place();
        await mouse.click(backToBook(reader)!);
        await leave(reader);
        equal(reader.place(), place, `place after ${what}`);
        // A swipe is one gesture until its stream rests.
        await quiet();
      }
    },
  },
  {
    name: "the end of the book opened again while it fades out stays",
    run: () =>
      withMotion(async () => {
        const reader = await atTheEnd();
        await finishes(reader, () => keys.press("ArrowRight"), "the right arrow");
        await mouse.click(backToBook(reader)!);
        await keys.press("ArrowRight");
        await quiet();
        assert(backToBook(reader), "It left with the fade it was called back from");
        // And it can still be left.
        await mouse.click(backToBook(reader)!);
        await leave(reader);
      }),
  },
  {
    name: "the end of the book shows the reader's marks, and one of them leads back to its page",
    async run(native) {
      storeKeepsMarks(native, [mark({ id: "h1", type: "highlight" })]);
      const reader = await atTheEnd();
      await finishes(reader, () => keys.press("ArrowRight"), "the right arrow");
      await mouse.click(await reader.screen.findByRole("button", { name: MARKED_SENTENCE }));
      await leave(reader);
      await until(() => equal(reader.told.chapters.at(-1), NOVEL_CHAPTERS.one.href, "chapter"));
      assert(onScreen(reader.inPage("opening")), "The marked page is not shown");
    },
  },
  {
    name: "a mark is gone back to once the end of the book has faded, unless the book was closed meanwhile",
    run: (native) =>
      withMotion(async () => {
        storeKeepsMarks(native, [mark({ id: "h1", type: "highlight" })]);
        const reader = await atTheEnd();
        await finishes(reader, () => keys.press("ArrowRight"), "the right arrow");
        await mouse.click(await reader.screen.findByRole("button", { name: MARKED_SENTENCE }));
        const place = reader.place();
        await reader.endReading();
        await quiet(600);
        equal(reader.place(), place, "place");
      }),
  },
  {
    name: "a click on the end of the book shows the controls; its way back to the shelf closes the book",
    async run() {
      const reader = await atTheEnd();
      await finishes(reader, () => keys.press("ArrowRight"), "the right arrow");
      await mouse.click({ x: 40, y: 600 });
      await until(() => assert(reader.shell.visible, "The controls did not appear"));
      await mouse.click(reader.screen.getByRole("button", { name: "Back to shelf" }));
      await until(() => equal(reader.told.closed, 1, "times the reader asked to close"));
    },
  },
  {
    name: "a look back is asked for once a reading, and after that only shown again",
    async run() {
      const reader = await atTheEnd();
      await finishes(reader, () => keys.press("ArrowRight"), "the right arrow");
      const store = getDefaultStore();
      const lookBack = () => mouse.click(reader.screen.getByRole("button", { name: "Look back on this book" }));
      await lookBack();
      await until(() => assert(store.get(askAiRequestAtom)?.prompt?.includes("Moby-Dick"), "Nothing was asked"));
      const first = store.get(askAiRequestAtom)!;
      equal(first.bookId, reader.bookId, "book asked about");
      assert(backToBook(reader), "Asking left the end of the book");
      // Also after leaving it and coming back.
      await mouse.click(backToBook(reader)!);
      await leave(reader);
      await finishes(reader, () => keys.press("ArrowRight"), "the right arrow");
      await lookBack();
      await until(() => assert(store.get(askAiRequestAtom)!.id !== first.id, "The chat was not shown again"));
      equal(store.get(askAiRequestAtom)!.prompt, undefined, "asked again");
    },
  },
  {
    name: "closing the book puts its end away, and the next reading may ask for a look back again",
    async run() {
      const reader = await atTheEnd();
      await finishes(reader, () => keys.press("ArrowRight"), "the right arrow");
      await mouse.click(reader.screen.getByRole("button", { name: "Look back on this book" }));
      await reader.endReading();
      await leave(reader);
      await reader.startReading();
      await quiet();
      assert(!backToBook(reader), "The end of the last reading greets the next");
      await finishes(reader, () => keys.press("ArrowRight"), "the right arrow");
      const store = getDefaultStore();
      store.set(askAiRequestAtom, null);
      await mouse.click(reader.screen.getByRole("button", { name: "Look back on this book" }));
      await until(() => assert(store.get(askAiRequestAtom)?.prompt, "Nothing was asked"));
    },
  },
];
