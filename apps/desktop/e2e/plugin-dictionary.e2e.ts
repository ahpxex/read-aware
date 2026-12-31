import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { type App, expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, systemStarts } from "./ai";
import { FakeModel, lastUserText } from "./fake-model";
import { freeOrigin, LocalRelay } from "./local-relay";
import { launchReadAware } from "./readaware";
import { connectRelayAccount, storedInTheClear } from "./sync";
import {
  backToShelf,
  BOOKS,
  bookPage,
  CHAPTER_1,
  CHAPTER_1_HEADING,
  DILEMMA,
  goToChapter3,
  openBook,
  openReaderPanel,
  openSettings,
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

  /** The words panel, opened from the reader's More menu. */
  const openWords = async () => {
    await showReaderControls(app);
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

describe("saved words on two devices of one account", () => {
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
});
