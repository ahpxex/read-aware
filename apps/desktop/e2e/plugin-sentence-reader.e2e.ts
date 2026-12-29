/**
 * Sentence Reader lets the reader walk a chapter one sentence or one
 * paragraph at a time; the selection shortcuts and the menu a click on it
 * opens then act on the sentence or paragraph in focus. Reading aloud by sentence is the Read-aloud Voices plugin's
 * test.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { copiedTexts } from "./clipboard";
import { launchReadAware } from "./readaware";
import { BOOKS, bookPage, clickWords, closeReaderPanel, goToChapter3, openBook, showReaderControls } from "./ui";

describe("the Sentence Reader plugin", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(() => app?.close());

  const toolbar = () => app.getByRole("toolbar", { name: "Read by sentence or paragraph" });
  const start = async () => {
    await showReaderControls(app);
    await app.getByRole("button", { name: "Start reading by sentence or paragraph" }).click();
    await expect(toolbar()).toBeVisible();
  };

  test("steps through a chapter by sentence and by paragraph, highlighting the one in focus", async () => {
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    await start();
    const bar = toolbar();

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

  test("a click on the sentence in focus opens its menu, which copies, underlines, notes and talks over it", async () => {
    const line = bookPage(app).getByText("by Kent Beck and Martin Fowler");
    const menu = app.getByRole("toolbar", { name: "Actions for the selection" });
    const openMenu = async () => {
      await line.click();
      await expect(menu).toBeVisible();
    };
    await start();
    // Left at paragraphs, the mode comes back to them.
    await toolbar().getByRole("button", { name: "Paragraph mode" }).click();
    await toolbar().getByRole("button", { name: "Next sentence" }).click();
    await expect(app.getByText(/^\d+ \/ \d+$/)).toHaveText(/^2 \/ /);

    // Highlighted before, it opens the mark's menu alone.
    const mark = app.getByRole("toolbar", { name: "Actions for the mark" });
    await line.click();
    await expect(mark).toBeVisible();
    await expect(menu).toHaveCount(0);
    await mark.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(mark).toHaveCount(0);

    await openMenu();
    // Escape puts away the menu and only then the mode.
    await app.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(toolbar()).toBeVisible();

    await openMenu();
    await menu.getByRole("button", { name: "Copy selection" }).click();
    assert(await copiedTexts(app)).toEqual(["by Kent Beck and Martin Fowler"]);
    await app.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    await openMenu();
    await menu.getByRole("button", { name: "Add a note" }).click();
    const card = app.getByRole("group", { name: "Notes on this passage" });
    const note = card.getByRole("textbox", { name: "Your note" });
    await note.fill("The authors of this chapter.");
    await note.press("ControlOrMeta+Enter");
    await expect(card).toHaveCount(0);
    await toolbar().getByRole("button", { name: "Notes", exact: true }).click();
    await expect(
      app
        .getByRole("region", { name: "Notes" })
        .getByRole("button", { name: /^“by Kent Beck and Martin Fowler” The authors of this chapter\./ }),
    ).toBeVisible();
    await closeReaderPanel(app, "Notes");
  });

  test("the menu of the sentence in focus highlights it, underlines it and takes it to the chat", async () => {
    const line = bookPage(app).getByText(/^“If it stinks, change it\.”/);
    const menu = app.getByRole("toolbar", { name: "Actions for the selection" });
    const mark = app.getByRole("toolbar", { name: "Actions for the mark" });
    await toolbar().getByRole("button", { name: "Next sentence" }).click();
    await expect(app.getByText(/^\d+ \/ \d+$/)).toHaveText(/^3 \/ /);
    // The first test highlighted the paragraph it is in.
    await clickWords(line, "it stinks");
    await mark.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(mark).toHaveCount(0);
    for (const style of ["Highlight", "Underline"]) {
      await clickWords(line, "it stinks");
      await menu.getByRole("button", { name: style, exact: true }).click();
      await expect(menu).toHaveCount(0);
      // The mark is drawn once it is kept; pressed before that, the words are only words.
      await expect(async () => {
        await clickWords(line, "it stinks");
        await expect(mark).toBeVisible({ timeout: 1_500 });
      }).toPass();
      await mark.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(mark).toHaveCount(0);
    }
    await clickWords(line, "it stinks");
    await menu.getByRole("button", { name: "Talk this over" }).click();
    const chat = app.getByRole("region", { name: "Chat" });
    await expect(chat).toContainText("If it stinks, change it.");
    await chat.getByRole("button", { name: "Close chat" }).click();
    await expect(chat).not.toBeInViewport();
  });

  test("its readout changes between the time read and the time of day, and its toolbar opens the reader's panels", async () => {
    // The top bar, shown to start the mode, lies over the readout.
    await app.keyboard.press(" ");
    await expect(app.getByRole("button", { name: "Back to shelf" })).toBeHidden();
    await app.getByRole("button", { name: /Time this session: \d+:\d\d$/ }).click();
    await app.getByRole("button", { name: /Current time: \d\d:\d\d/ }).click();
    await expect(app.getByRole("button", { name: /Time this session: \d+:\d\d$/ })).toBeVisible();

    await toolbar().getByRole("button", { name: "Table of contents" }).click();
    await expect(app.getByRole("region", { name: "Table of contents" })).toBeInViewport();
    await closeReaderPanel(app, "Table of contents");
    await toolbar().getByRole("button", { name: "Chat", exact: true }).click();
    const chat = app.getByRole("region", { name: "Chat" });
    await chat.getByRole("button", { name: "Close chat" }).click();
    await expect(chat).not.toBeInViewport();
    await toolbar().getByRole("button", { name: "Reading appearance" }).click();
    await expect(app.getByRole("tablist", { name: "Reading appearance" })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(app.getByRole("tablist", { name: "Reading appearance" })).toHaveCount(0);
  });
});
