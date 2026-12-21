import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, systemStarts } from "./ai";
import { FakeModel, lastUserText } from "./fake-model";
import { launchReadAware } from "./readaware";
import { BOOKS, bookPage, goToChapter3, openBook } from "./ui";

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
});
