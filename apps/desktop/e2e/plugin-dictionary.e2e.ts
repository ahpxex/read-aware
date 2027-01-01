import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { type App, expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, systemStarts } from "./ai";
import { type ChatRequest, FakeModel, lastUserText, systemText } from "./fake-model";
import { freeOrigin, LocalRelay } from "./local-relay";
import { launchReadAware } from "./readaware";
import { connectRelayAccount, storedInTheClear } from "./sync";
import {
  backToShelf,
  BOOKS,
  bookPage,
  CHAPTER_1,
  CHAPTER_1_HEADING,
  closeReaderPanel,
  closeSettings,
  DILEMMA,
  goToChapter3,
  leaveReader,
  openBook,
  openReaderPanel,
  openSettings,
  openPluginPage,
  selectPassage,
  showReaderControls,
} from "./ui";

const SENTENCES = [
  "Now comes the dilemma.",
  "It is easy to explain how to delete an instance variable or create a hierarchy.",
  "These are simple matters.",
];
const TRANSLATED = ["难题来了。", "怎样删掉一个实例变量、怎样建立一个层次结构，这很容易讲清楚。", "这些都是简单的事。"];
const isTranslation = systemStarts("You are a literary translator embedded in a reading app.");
const isEntry = systemStarts("You are a meticulous lexicographer embedded in a reading app.");

/** Opens the saved words from the command palette. */
async function openSavedWords(app: App) {
  await app.keyboard.press("ControlOrMeta+k");
  await app
    .getByRole("dialog")
    .getByRole("option", { name: /^Dictionary: saved words/ })
    .click();
  return app.getByRole("dialog", { name: "Dictionary" });
}

describe("the Dictionary plugin", () => {
  let app: LaunchedApp;
  const model = FakeModel.start();
  answerBackgroundWork(model);
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
  });

  test("looks a word up in the context it was read in", async () => {
    await connectModel(app, model);
    model.respond(systemStarts("You are a meticulous lexicographer embedded in a reading app."), {
      text: JSON.stringify({
        headword: "stink",
        pronunciation: "/stɪŋk/",
        gist: "Here: to show that something is wrong and needs changing.",
        senses: [
          {
            partOfSpeech: "verb",
            definition: "To give off a strong, unpleasant smell.",
            examples: ["The bins stink."],
          },
        ],
        etymology: "Old English stincan.",
      }),
    });
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    await bookPage(app)
      .getByText(/^“If it stinks, change it\.”/)
      .selectText({ text: "stinks" });
    await app.getByRole("button", { name: "Look up", exact: true }).click();
    const dictionary = app.getByRole("dialog", { name: "Dictionary" });
    await expect(dictionary.getByText("To give off a strong, unpleasant smell.")).toBeVisible();
    await expect(dictionary.getByText("Here: to show that something is wrong and needs changing.")).toBeVisible();

    const lookup = model.requests.filter(systemStarts("You are a meticulous lexicographer")).at(-1);
    assert(lookup && lastUserText(lookup)).toContain('"selection":"stinks"');
    assert(lookup && lastUserText(lookup)).toContain("Grandma Beck");
    await app.keyboard.press("Escape");
    await expect(dictionary).toHaveCount(0);
  });

  test("translates a passage beside its original, whose words can be looked up", async () => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (finish = resolve));
    model.respond(
      isTranslation,
      { text: TRANSLATED.map((sentence, index) => `[${index + 1}] ${sentence}`).join("\n") },
      { finishAfter: held },
    );
    model.respond(isEntry, {
      text: "GIST: Here: a hard choice about when to refactor.\nHEADWORD: dilemma\nSENSE: noun | A choice between two bad ends.\n",
    });
    await selectPassage(app, DILEMMA, SENTENCES.join(" "));
    // The same action, named for what it does with a passage.
    await expect(app.getByRole("button", { name: "Look up", exact: true })).toHaveCount(0);
    await app.getByRole("button", { name: "Translate", exact: true }).click();
    const dialog = app.getByRole("dialog", { name: "Translate" });
    // The first sentences can be read while the last is being written.
    await expect(dialog.getByText(TRANSLATED[0]!)).toBeVisible();
    await expect(dialog.getByText(TRANSLATED[2]!)).toHaveCount(0);
    finish();
    await expect(dialog.getByText(TRANSLATED[2]!)).toBeVisible();
    const request = model.requests.filter(isTranslation).at(-1);
    assert(request && lastUserText(request)).toContain(`[1] ${SENTENCES[0]}`);

    // Each sentence stands level with its translation.
    const top = (text: string) => dialog.getByText(text).evaluate((element) => element.getBoundingClientRect().top);
    const word = dialog.getByRole("button", { name: "dilemma", exact: true });
    assert(
      Math.abs(
        (await top(TRANSLATED[0]!)) -
          (await word.evaluate((w) => w.closest("[data-source]")!.getBoundingClientRect().top)),
      ),
    ).toBeLessThan(2);

    await word.click();
    const card = app.getByRole("dialog", { name: "dilemma" });
    await expect(card.getByText("A choice between two bad ends.")).toBeVisible();
    await expect(dialog.getByText(TRANSLATED[0]!)).toBeVisible();
    assert(lastUserText(model.requests.filter(isEntry).at(-1)!)).toContain(SENTENCES[0]!);

    // Another word takes the card over; Escape puts away the card and not the translation.
    await dialog.getByRole("button", { name: "comes", exact: true }).click();
    await expect(card).toHaveCount(0);
    // A card opens on its word at once, and says that it is being written until the word is saved.
    const expectSaved = async (name: string) => {
      const opened = app.getByRole("dialog", { name });
      await expect(opened.getByText("A choice between two bad ends.")).toBeVisible();
      await expect(opened.getByText("Writing the full entry…")).toHaveCount(0);
    };
    await expectSaved("comes");
    await app.keyboard.press("Escape");
    await expect(app.getByRole("dialog", { name: "comes" })).toHaveCount(0);
    await expect(dialog).toBeVisible();

    // Several words are selected and then looked up together.
    await dialog.getByText(SENTENCES[1]!).selectText({ text: "instance variable" });
    await dialog.getByRole("button", { name: "Look up", exact: true }).click();
    await expectSaved("instance variable");
    await app.keyboard.press("Escape");
    await app.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("keeps the words that were looked up, and not the passage", async () => {
    const saved = await openSavedWords(app);
    await expect(saved.getByText("comes", { exact: true })).toBeVisible();
    await expect(saved.getByText("instance variable", { exact: true })).toBeVisible();
    await expect(saved.getByText(/^Now comes/)).toHaveCount(0);
    await app.keyboard.press("Escape");
  });

  test("speaks of selected words by itself once the reader wants it, in a card that goes with them", async () => {
    const card = app.getByRole("region", { name: /^(Look up|Translate)$/ });
    const bar = app.getByRole("toolbar", { name: "Actions for the selection" });
    const unselect = async () => {
      await app.keyboard.press("Escape");
      await expect(bar).toHaveCount(0);
    };
    const glances = () => model.requests.filter((request) => isEntry(request) || isTranslation(request)).length;
    const from = glances();

    // Off until it is asked for.
    await unselect();
    await selectPassage(app, DILEMMA, "matters");
    await expect(bar).toBeVisible();
    await app.keyboard.press("Escape");
    await Bun.sleep(1_000);
    assert(glances()).toBe(from);
    const page = await openPluginPage(app, "Dictionary");
    const choice = page.getByRole("switch", { name: "Show right away when I select" });
    await expect(choice).not.toBeChecked();
    await choice.click();
    await expect(choice).toBeChecked();
    await closeSettings(app);

    model.respond(isEntry, {
      text: "GIST: Here: things that are easily dealt with.\nHEADWORD: matter\nSENSE: noun | A subject to be dealt with.\n",
    });
    await selectPassage(app, DILEMMA, "matters");
    await expect(card.getByText("Here: things that are easily dealt with.")).toBeVisible();
    await expect(card.getByText("A subject to be dealt with.")).toHaveCount(0);
    // Marking the words is as near as before, and the card covers neither them nor the bar.
    await expect(bar.getByRole("button", { name: "Highlight", exact: true })).toBeVisible();
    const [cardBox, barBox] = [await card.boundingBox(), await bar.boundingBox()];
    assert(cardBox!.y >= barBox!.y + barBox!.height || cardBox!.y + cardBox!.height <= barBox!.y).toBe(true);
    // A press on the card, or turning its wheel, leaves the words selected and the page where it is.
    await card.click();
    await expect(bar).toBeVisible();
    await unselect();
    await expect(card).toHaveCount(0);

    // The book is in the reader's language: a sentence of it needs no translation.
    await selectPassage(app, DILEMMA, SENTENCES[2]!);
    await expect(bar).toBeVisible();
    const before = glances();
    await Bun.sleep(1_000);
    assert(glances()).toBe(before);
    await expect(card).toHaveCount(0);

    // Into another language it does; the sentence is not saved, nor is the word that was only glanced at.
    await app.getByRole("button", { name: "Translate", exact: true }).click();
    const dialog = app.getByRole("dialog", { name: "Translate" });
    await dialog.getByRole("button", { name: /^Target language/ }).click();
    await app.getByRole("menuitem", { name: "简体中文" }).click();
    await expect(dialog.getByText(TRANSLATED[0]!)).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await unselect();
    await selectPassage(app, DILEMMA, SENTENCES.slice(0, 2).join(" "));
    await expect(card.getByText(TRANSLATED.slice(0, 2).join(""))).toBeVisible();
    await unselect();
    const saved = await openSavedWords(app);
    await expect(saved.getByText("comes", { exact: true })).toBeVisible();
    await expect(saved.getByText("matters", { exact: true })).toHaveCount(0);
    await app.keyboard.press("Escape");

    const again = await openPluginPage(app, "Dictionary");
    await again.getByRole("switch", { name: "Show right away when I select" }).click();
    await closeSettings(app);
  });

  test("finds the saved words in the app's search, and opens the one chosen", async () => {
    await app.keyboard.press("Escape");
    await app.keyboard.press("ControlOrMeta+K");
    const palette = app.getByRole("dialog", { name: "Search everything…" });
    await palette.getByRole("combobox").fill("stin");
    const words = palette.getByRole("group", { name: "Saved words" });
    await words.getByRole("option", { name: /^stinks/ }).click();
    await expect(palette).toHaveCount(0);
    const entry = app.getByRole("dialog", { name: "Dictionary" });
    await expect(entry.getByRole("heading", { name: "stink", exact: true })).toBeVisible();
    await expect(entry.getByRole("button", { name: "Delete word" })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(entry).toHaveCount(0);
  });

  /** The words panel, opened from the reader's More menu. */
  const openWords = async () => {
    await showReaderControls(app);
    // What was saved just now is said over the corner this menu is in, for as long as the pointer is there.
    const saved = app.getByRole("status").filter({ hasText: /^Saved “/ });
    while ((await saved.count()) > 0) await saved.first().getByRole("button", { name: "Dismiss" }).click();
    await app.getByRole("button", { name: "More", exact: true }).click();
    await app.getByRole("button", { name: "Words", exact: true }).click();
    const words = app.getByRole("region", { name: "Words" });
    await expect(words).toBeInViewport();
    return words;
  };
  /** Waits until the panel reads like this, from its top. */
  const expectRead = (words: Locator, pattern: RegExp) =>
    expect(async () => assert(await words.innerText()).toMatch(pattern)).toPass();
  const chapterWords = /On this page\s+stinks\s[^]*dilemma/;
  const stinksElsewhere = /(In|Elsewhere in) this book[^]*stinks/;

  test("keeps the book's words beside the page, those on it first", async () => {
    // The passage is still selected, with its menu.
    await app.keyboard.press("Escape");
    await expect(app.getByRole("toolbar", { name: "Actions for the selection" })).toHaveCount(0);
    let words = await openWords();
    await expectRead(words, chapterWords);
    await words.getByRole("button", { name: "Pin beside the page" }).click();

    // The panel follows the page, and leads from a word to the place it was read at.
    const contents = await openReaderPanel(app, "Table of contents");
    await contents.getByRole("button", { name: CHAPTER_1, exact: true }).click();
    await expect(bookPage(app).getByRole("heading", { name: CHAPTER_1_HEADING })).toBeInViewport();
    await expectRead(words, stinksElsewhere);
    await words.getByRole("button", { name: /^stinks/ }).click();
    await expect(words.getByText("To give off a strong, unpleasant smell.")).toBeVisible();
    await words.getByRole("button", { name: "Show in book" }).click();
    await expect(bookPage(app).getByText(/^“If it stinks, change it\.”/)).toBeInViewport();
    await expect(words.getByText("To give off a strong, unpleasant smell.")).toBeVisible();
    await words.getByRole("button", { name: "Back", exact: true }).click();
    await expectRead(words, chapterWords);

    // The chat takes its place, and gives it back.
    await showReaderControls(app);
    await app.getByRole("button", { name: "Chat", exact: true }).click();
    await expect(app.getByRole("region", { name: "Chat" })).toBeInViewport();
    await expect(words).toHaveCount(0);
    words = await openWords();
    await expect(app.getByRole("region", { name: "Chat" })).toHaveCount(0);

    // The book opens with it the next time.
    app = await app.restart();
    await openBook(app, BOOKS.refactoring.title);
    words = app.getByRole("region", { name: "Words" });
    await expect(words).toBeInViewport();
    await expectRead(words, chapterWords);
  });

  test("the words panel catches up with the pages turned while it was out of sight", async () => {
    const words = app.getByRole("region", { name: "Words" });
    const back = app.getByRole("button", { name: "Back to shelf" });
    const pageWidth = () => app.locator("foliate-paginator").evaluate((engine) => engine.getBoundingClientRect().width);
    const beside = await pageWidth();
    await words.getByRole("button", { name: "Unpin from beside the page" }).click();
    // Letting go of it shows the controls it now belongs to, and lays the page out anew under it.
    await expect(back).toBeVisible();
    await expect(async () => assert(await pageWidth()).toBeGreaterThan(beside)).toPass();
    await expect(bookPage(app).getByText(DILEMMA)).toBeInViewport();
    // A turned page puts the controls away, and the panel with them.
    await expect(async () => {
      await app.keyboard.press("ArrowRight");
      await expect(bookPage(app).getByText(DILEMMA)).not.toBeInViewport({ timeout: 1_000 });
    }).toPass();
    await expect(back).toBeHidden();
    await expect(words).not.toBeInViewport();
    await showReaderControls(app);
    await expect(words).toBeInViewport();
    await expectRead(words, stinksElsewhere);

    await words.getByRole("button", { name: /^stinks/ }).click();
    await words.getByRole("button", { name: "Delete word" }).click();
    await expect(words.getByRole("button", { name: /^dilemma/ })).toBeVisible();
    await expect(words.getByRole("button", { name: /^stinks/ })).toHaveCount(0);
    await words.getByRole("button", { name: "Close panel" }).click();
    await expect(words).toHaveCount(0);
  });
});

/** How the paragraph the tests look at begins in the book, and in its translation here. */
const OPENING = "Now comes the dilemma.";
const isPage = (request: ChatRequest) =>
  isTranslation(request) && systemText(request).includes("Translate the page a reader is at");
/** The paragraphs of a request, numbered from 1 as the model sees them. */
const paragraphsOf = (request: ChatRequest) =>
  [...lastUserText(request).matchAll(/(?:"|\\n)\[\d+\] (.*?)(?="|\\)/g)].map((match) => match[1]!);
const translate = (request: ChatRequest) => ({
  text: paragraphsOf(request)
    .map((text, index) => `[${index + 1}] 译文：${text.slice(0, 40)}`)
    .join("\n"),
});

/** The panel of a page content, opened from the reader's More menu. */
const openContent = async (app: App, name: string) => {
  await showReaderControls(app);
  await app.getByRole("button", { name: "More", exact: true }).click();
  await app.getByRole("button", { name, exact: true }).click();
  const panel = app.getByRole("dialog", { name });
  await expect(panel.getByRole("group", { name })).toBeVisible();
  return panel;
};
const choose = async (app: App, content: string, place: string) => {
  const panel = await openContent(app, content);
  const choice = panel.getByRole("group", { name: content }).getByRole("button", { name: place, exact: true });
  await choice.click();
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await app.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  // The page is read without the controls and the panels that come with them.
  const back = app.getByRole("button", { name: "Back to shelf" });
  await expect(async () => {
    if (await back.isVisible()) await app.keyboard.press(" ");
    await expect(back).toBeHidden({ timeout: 1_000 });
  }).toPass();
};

describe("a translation on the page", () => {
  let app: LaunchedApp;
  const model = FakeModel.start();
  answerBackgroundWork(model);
  /** What was asked for since the last failure, whose paragraphs are asked for again. */
  let answeredFrom = 0;
  const asked = () => model.requests.slice(answeredFrom).filter(isPage).flatMap(paragraphsOf);
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file], viewport: { width: 1400, height: 900 } });
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
  });

  /**
   * Where the paragraph's words and its translation stand; null while it has
   * none, or is not on the page. Found by the book's own text: a locator reads
   * what a page shows, the translation at the paragraph's head included.
   */
  const places = () =>
    bookPage(app)
      .locator("body")
      .evaluate((body, opening) => {
        const block = [...body.querySelectorAll("p")].find((p) => p.textContent?.startsWith(opening));
        const inset = block?.querySelector("foliate-inset");
        const note = inset?.shadowRoot?.textContent ?? "";
        if (!block || !inset || note.length < 3) return null;
        const text = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        const first = text.nextNode()!;
        let last = first;
        for (let next = text.nextNode(); next; next = text.nextNode()) if (next.nodeValue?.trim()) last = next;
        const words = document.createRange();
        words.setStart(first, 0);
        words.setEnd(last, last.nodeValue!.length);
        const frame = body.ownerDocument.defaultView!.frameElement!.getBoundingClientRect();
        // In a small window the paragraph goes on overleaf: only its lines in view stand beside anything.
        const lines = [...words.getClientRects()].filter(
          (line) => frame.left + line.right > 0 && frame.left + line.left < innerWidth,
        );
        if (!lines.length) return null;
        const box = inset.getBoundingClientRect();
        /** Where this paragraph's text and the indented epigraph's start, in both columns. */
        const epigraph = [...body.querySelectorAll("p")].find((p) => p.textContent?.startsWith("“If it stinks"))!;
        const indents = [block, epigraph].map(
          (of) => of.querySelector("foliate-inset")!.getBoundingClientRect().left - of.getBoundingClientRect().left,
        );
        return {
          note,
          text: block.textContent,
          words: {
            left: Math.min(...lines.map((line) => line.left)),
            right: Math.max(...lines.map((line) => line.right)),
            top: Math.min(...lines.map((line) => line.top)),
            bottom: Math.max(...lines.map((line) => line.bottom)),
          },
          inset: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
          indents,
        };
      }, OPENING);
  const expectPlaced = (check: (place: NonNullable<Awaited<ReturnType<typeof places>>>) => void) =>
    expect(async () => {
      const place = await places();
      assert(place).not.toBeNull();
      check(place!);
    }).toPass({ timeout: 20_000 });

  test("is asked for once the reader wants it, and says so when the page needs none", async () => {
    await connectModel(app, model);
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    assert(asked()).toEqual([]);
    const panel = await openContent(app, "Translation");
    await panel.getByRole("button", { name: "Under the text", exact: true }).click();
    // An English book in an English app has nothing to translate until another language is chosen.
    await expect(panel.getByText("There’s nothing to show for this page.")).toBeVisible();
    assert(asked()).toEqual([]);

    model.respond(isPage, { error: { status: 401, message: "The key is not valid" } }, { times: 1 });
    await panel.getByRole("combobox", { name: "Translate into" }).click();
    await app.getByRole("option", { name: "简体中文" }).click();
    await expect(panel.getByText("There’s nothing to show for this page.")).toHaveCount(0);
    // What went wrong is said where the choice is made, and what to do about it.
    await expect(panel.getByRole("alert")).toBeVisible();
    model.respond(isPage, translate);
    await app.keyboard.press("Escape");
  });

  test("stands under each paragraph, and is no part of the book", async () => {
    // Turned off and on again, it asks again: the key may have been put right.
    await choose(app, "Translation", "Off");
    answeredFrom = model.requests.length;
    await choose(app, "Translation", "Under the text");
    await expectPlaced(({ note, text, words, inset }) => {
      assert(note).toStartWith(`译文：${OPENING}`);
      assert(text).not.toContain("译文");
      assert(inset.top).toBeGreaterThanOrEqual(words.bottom - 1);
      assert(Math.abs(inset.left - words.left)).toBeLessThan(40);
    });
    // Only what is read and a little more, and nothing twice.
    assert(new Set(asked()).size).toBe(asked().length);
    await selectPassage(app, DILEMMA, OPENING);
    await app.getByRole("button", { name: "Highlight", exact: true }).click();
    await app.keyboard.press("Escape");
    const notes = await openReaderPanel(app, "Notes");
    await expect(notes.getByText(new RegExp(`^“?${OPENING}”?$`))).toBeVisible();
    await expect(notes.getByText("译文")).toHaveCount(0);
    await closeReaderPanel(app, "Notes");
  });

  test("moves beside the text and into the margin without losing the place", async () => {
    const before = asked().length;
    await choose(app, "Translation", "Side by side");
    await expectPlaced(({ words, inset, indents }) => {
      assert(inset.left).toBeGreaterThan(words.right - 1);
      assert(Math.abs(inset.top - words.top)).toBeLessThan(12);
      // The second column repeats the first, down to the indented epigraph.
      assert(Math.abs(indents[0]! - indents[1]!)).toBeLessThan(2);
      assert(Math.abs(inset.right - inset.left - (words.right - words.left))).toBeLessThan(60);
    });
    await choose(app, "Translation", "In the margin");
    await expectPlaced(({ words, inset }) => {
      assert(inset.left).toBeGreaterThan(words.right - 1);
      assert(inset.right - inset.left).toBeLessThan((words.right - words.left) / 2);
    });
    // The pages turned past are not translated again for standing elsewhere.
    assert(new Set(asked()).size).toBe(asked().length);
    assert(asked().length - before).toBeLessThan(20);
  });

  test("is there again when the book is, without the model", async () => {
    app = await app.restart();
    const before = asked();
    await openBook(app, BOOKS.refactoring.title);
    await expectPlaced(({ note }) => assert(note).toStartWith(`译文：${OPENING}`));
    assert(asked().filter((text) => before.includes(text)).length).toBe(before.length);
  });

  test("shares the page with the saved words' meanings, over the words", async () => {
    model.respond(isEntry, {
      text: "GIST: 左右为难的处境。\nHEADWORD: dilemma\nSENSE: noun | 进退两难的处境，两个选择都不好\n",
    });
    model.respond(systemStarts("You write the tiny glosses a reader sees over difficult words"), { text: "[1] 两难" });
    await choose(app, "Translation", "Under the text");
    await selectPassage(app, DILEMMA, "dilemma");
    await app.getByRole("button", { name: "Look up", exact: true }).click();
    const card = app.getByRole("dialog", { name: "Dictionary" });
    await expect(card.getByText("左右为难的处境。")).toBeVisible();
    await expect(card.getByText("Writing the full entry…")).toHaveCount(0);
    await app.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    // The word is still selected, with its menu.
    await app.keyboard.press("Escape");
    await expect(app.getByRole("toolbar", { name: "Actions for the selection" })).toHaveCount(0);
    await choose(app, "Saved words’ meanings", "Above the words");
    await expect(app.locator("foliate-paginator").getByText("两难").first()).toBeVisible();
    await expectPlaced(({ note }) => assert(note).toStartWith("译文："));

    await choose(app, "Translation", "Off");
    await choose(app, "Saved words’ meanings", "Off");
    await expect(bookPage(app).locator("foliate-inset")).toHaveCount(0);
    await expect(app.locator("foliate-paginator").getByText("两难")).toHaveCount(0);
    await expect(bookPage(app).getByText(DILEMMA)).toBeInViewport();
  });
});

describe("two devices of one account", () => {
  let relay: LocalRelay;
  let first: LaunchedApp;
  let second: LaunchedApp;
  const model = FakeModel.start();
  answerBackgroundWork(model);
  const connect = (app: App, account: "new" | "existing") =>
    connectRelayAccount(app, account, {
      account: (on) => openSettings(on, "Account"),
      sync: (on) => openSettings(on, "Data & Sync"),
    });
  beforeAll(async () => {
    relay = await LocalRelay.start({ origin: await freeOrigin() });
    [first, second] = await Promise.all([
      launchReadAware({ library: [BOOKS.refactoring.file], relay: relay.origin }),
      launchReadAware({ relay: relay.origin }),
    ]);
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
    await relay?.stop();
    await model.stop();
  });

  const lookUp = async (app: App, word: string, meaning: string) => {
    model.respond(isEntry, { text: `GIST: Here: ${meaning}\nHEADWORD: ${word}\nSENSE: noun | ${meaning}\n` });
    await bookPage(app).getByText(DILEMMA).selectText({ text: word });
    await app.getByRole("button", { name: "Look up", exact: true }).click();
    const card = app.getByRole("dialog", { name: "Dictionary" });
    await expect(card.getByText(meaning, { exact: true })).toBeVisible();
    await expect(card.getByText("Writing the full entry…")).toHaveCount(0);
    await app.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
  };

  test("words saved before the account was connected reach a device that joins it", async () => {
    await connectModel(first, model);
    await openBook(first, BOOKS.refactoring.title);
    await goToChapter3(first);
    await lookUp(first, "dilemma", "A choice between two bad ends.");
    await backToShelf(first);
    await connect(first, "new");
    await connect(second, "existing");

    const saved = await openSavedWords(second);
    await expect(saved.getByText("dilemma", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(saved.getByText("A choice between two bad ends.")).toBeVisible();
    assert(storedInTheClear(relay.storedFiles(), ["dilemma", "A choice between two bad ends."])).toEqual([]);
  });

  test("a word looked up on one device appears in the list open on the other", async () => {
    await openBook(first, BOOKS.refactoring.title);
    await goToChapter3(first);
    await lookUp(first, "hierarchy", "An order of ranks.");
    await backToShelf(first);
    const saved = second.getByRole("dialog", { name: "Dictionary" });
    await expect(saved.getByText("hierarchy", { exact: true })).toBeVisible({ timeout: 30_000 });
  });

  test("a word deleted on the other device goes from both", async () => {
    const list = await openSavedWords(first);
    await expect(list.getByText("dilemma", { exact: true })).toBeVisible();
    await second.getByRole("dialog", { name: "Dictionary" }).getByText("dilemma", { exact: true }).click();
    await second.getByRole("button", { name: "Delete word" }).click();
    await expect(list.getByText("dilemma", { exact: true })).toHaveCount(0, { timeout: 30_000 });
    await expect(list.getByText("hierarchy", { exact: true })).toBeVisible();
  });

  test("a page translated on one device appears on the other, and is not asked for twice", async () => {
    const expectTranslated = (app: App, timeout: number) =>
      expect(async () => {
        // A translation is in the shadow of its place in the paragraph, with no role of its own.
        const notes = await bookPage(app)
          .locator("body")
          .evaluate((body) => [...body.querySelectorAll("foliate-inset")].map((note) => note.shadowRoot?.textContent));
        assert(notes.filter((note) => note?.startsWith(`译文：${OPENING}`))).toHaveLength(1);
      }).toPass({ timeout });
    const turnOn = async (app: App) => {
      await leaveReader(app);
      await openBook(app, BOOKS.refactoring.title);
      await goToChapter3(app);
      const panel = await openContent(app, "Translation");
      await panel.getByRole("button", { name: "Under the text", exact: true }).click();
      await panel.getByRole("combobox", { name: "Translate into" }).click();
      await app.getByRole("option", { name: "简体中文" }).click();
      return panel;
    };
    // The second device has the page open, and no model answers it.
    model.respond(isPage, { error: { status: 401, message: "The key is not valid" } });
    await expect((await turnOn(second)).getByRole("alert")).toBeVisible();
    await second.keyboard.press("Escape");
    const answeredFrom = model.requests.length;

    model.respond(isPage, translate);
    await turnOn(first);
    await first.keyboard.press("Escape");
    await expectTranslated(first, 20_000);
    await expectTranslated(second, 45_000);
    const asked = model.requests.slice(answeredFrom).filter(isPage).flatMap(paragraphsOf);
    assert(asked.filter((text) => text.startsWith(OPENING))).toHaveLength(1);
    assert(storedInTheClear(relay.storedFiles(), ["译文：", OPENING])).toEqual([]);
  });
});
