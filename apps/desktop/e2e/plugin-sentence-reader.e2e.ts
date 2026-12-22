/**
 * Sentence Reader lets the reader walk a chapter one sentence or one
 * paragraph at a time; the selection shortcuts then act on the sentence or
 * paragraph in focus. Reading aloud by sentence is the TTS Voices plugin's
 * test.
 */
import { afterAll, beforeAll, describe, test } from "bun:test";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import { BOOKS, closeReaderPanel, goToChapter3, openBook, showReaderControls } from "./ui";

describe("the Sentence Reader plugin", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(() => app?.close());

  test("steps through a chapter by sentence and by paragraph, highlighting the one in focus", async () => {
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    await showReaderControls(app);
    await app.getByRole("button", { name: "Start reading by sentence or paragraph" }).click();
    const bar = app.getByRole("toolbar", { name: "Read by sentence or paragraph" });
    await expect(bar).toBeVisible();

    // The chapter's heading is the first sentence; the byline is the next.
    // The shortcuts act on the unit the page shows in focus, and a step lands
    // after its click: the readout says when it has.
    const position = app.getByText(/^\d+ \/ \d+$/);
    await expect(position).toHaveText(/^1 \/ /);
    await bar.getByRole("button", { name: "Next sentence" }).click();
    await expect(position).toHaveText(/^2 \/ /);
    await app.keyboard.press("h");
    // While the mode runs, its toolbar is the reader's: its Notes opens the panel.
    const notes = app.getByRole("region", { name: "Notes" });
    await bar.getByRole("button", { name: "Notes", exact: true }).click();
    await expect(notes.getByRole("button", { name: /^“by Kent Beck and Martin Fowler”/ })).toBeVisible();
    await closeReaderPanel(app, "Notes");

    await bar.getByRole("button", { name: "Paragraph mode" }).click();
    await expect(bar.getByRole("button", { name: "Next sentence" })).toHaveCount(0);
    await expect(position).toHaveText(/^2 \/ /);
    await bar.getByRole("button", { name: "Next paragraph" }).click();
    await expect(position).toHaveText(/^3 \/ /);
    await app.keyboard.press("h");
    await bar.getByRole("button", { name: "Notes", exact: true }).click();
    await expect(
      notes.getByRole("button", { name: /^““If it stinks, change it\.” — Grandma Beck, discussing child-rearing/ }),
    ).toBeVisible();
    await closeReaderPanel(app, "Notes");

    await bar.getByRole("button", { name: "Exit reading by sentence or paragraph" }).click();
    await expect(bar).toHaveCount(0);
  });
});
