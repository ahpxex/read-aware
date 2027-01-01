/** Figures in the agent's replies: drawn in the reply, enlarged, pressed to go to the book, kept with the conversation; and the book's own pictures. */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, isCompanion, isLibrarian } from "./ai";
import { copiedTexts, standInForClipboard } from "./clipboard";
import { type ChatRequest, FakeModel, hasToolResult, lastUserText, toolResult } from "./fake-model";
import { launchReadAware } from "./readaware";
import { backToShelf, bookPage, BOOKS, goTo, openBook, showReaderControls, textStored } from "./ui";

const STINKS = /^“If it stinks, change it\.”/;

/** The first passage a `search_book_text` result found. */
function found(request: ChatRequest): { bookId?: string; chapterIndex: number; paragraph: number } {
  const text = toolResult(request, "search_book_text") ?? "";
  const field = (name: string) => new RegExp(`"${name}":\\s*"?([^",}\\]]+)`).exec(text)?.[1];
  return {
    bookId: field("bookId"),
    chapterIndex: Number(field("chapterIndex")),
    paragraph: Number(field("paragraph")),
  };
}

/** In a picture of `src`: its size, and whether something is drawn on its ground. */
const pictureOf = (image: Locator) =>
  image.evaluate(async (element) => {
    const picture = element as HTMLImageElement;
    await picture.decode();
    const canvas = document.createElement("canvas");
    canvas.width = picture.naturalWidth;
    canvas.height = picture.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(picture, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const colors = new Set<number>();
    for (let at = 0; at < data.length; at += 4) colors.add((data[at]! << 16) | (data[at + 1]! << 8) | data[at + 2]!);
    return { width: canvas.width, height: canvas.height, colors: colors.size, opaque: data[3] === 255 };
  });

describe("figures in a reply", () => {
  let app: LaunchedApp;
  const model = FakeModel.start();
  answerBackgroundWork(model);

  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.karamazov.file] });
    await standInForClipboard(app);
    await connectModel(app, model);
    // The agent's search reads the books that have been opened here.
    await openBook(app, BOOKS.refactoring.title);
    await textStored(app, BOOKS.refactoring.title);
    await backToShelf(app);
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
  });

  const question = "Draw me how the chapter on smells is laid out.";

  test("one is drawn where the agent drew it, and what is pressed in it opens the book at its place", async () => {
    const asked = (request: ChatRequest) => isLibrarian(request) && lastUserText(request).includes(question);
    model.respond((request) => asked(request) && !hasToolResult(request, "search_book_text"), {
      toolCalls: [{ name: "search_book_text", arguments: { queries: ["If it stinks, change it"] } }],
    });
    model.respond(
      (request) =>
        asked(request) && hasToolResult(request, "search_book_text") && !hasToolResult(request, "draw_figure"),
      (request) => {
        const { bookId, chapterIndex, paragraph } = found(request);
        return {
          toolCalls: [
            {
              name: "draw_figure",
              arguments: {
                kind: "map",
                title: "Bad smells",
                bookId,
                items: [
                  { text: "Grandma Beck’s rule", depth: 1, chapterIndex, paragraph },
                  { text: "Duplicated code", depth: 1, chapterIndex },
                  { text: "Long function", depth: 1 },
                  { text: "Extract it", depth: 2 },
                ],
              },
            },
          ],
        };
      },
    );
    model.respond((request) => asked(request) && hasToolResult(request, "draw_figure"), {
      text: "The rest of the chapter is a list of smells.",
    });

    await goTo(app, "Agent");
    await app.getByRole("textbox", { name: "Message" }).fill(question);
    await app.getByRole("button", { name: "Send" }).click();
    const figure = app.getByRole("group", { name: "Bad smells" });
    await expect(figure).toBeVisible();
    await expect(app.getByRole("paragraph").filter({ hasText: "The rest of the chapter" })).toBeVisible();
    // Only what has a place in the book can be pressed.
    await expect(figure.getByRole("button")).toHaveCount(2);

    await figure.getByRole("button", { name: /^Grandma Beck’s rule/ }).click();
    await expect(app.getByRole("navigation", { name: "Primary navigation" })).toHaveCount(0, { timeout: 20_000 });
    await expect(bookPage(app).getByText(STINKS)).toBeInViewport({ timeout: 20_000 });
    await backToShelf(app);
  });

  test("one is enlarged as a picture, copied with its message in words, and still there later", async () => {
    await goTo(app, "Agent");
    const figure = app.getByRole("group", { name: "Bad smells" });
    await expect(figure).toBeVisible();
    await figure.hover();
    await app.getByRole("button", { name: "Enlarge the figure" }).click();
    const viewer = app.getByRole("dialog", { name: "Bad smells" });
    // WebKit may paint nothing of a picture this large while it is still decoding it, `decode()` or not.
    await expect(async () => {
      const picture = await pictureOf(viewer.getByRole("img", { name: "Bad smells" }));
      assert(picture.width).toBeGreaterThan(900);
      assert(picture.opaque).toBe(true);
      assert(picture.colors).toBeGreaterThan(20);
    }).toPass();
    await app.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);

    await app.getByRole("button", { name: "Copy message" }).last().click();
    const [copied] = await copiedTexts(app);
    assert(copied).toContain("- Long function\n  - Extract it");
    assert(copied).toContain("The rest of the chapter is a list of smells.");
  });

  test("the book's own picture is shown in the reply, over the name of its place, and leads there", async () => {
    const asking = "Is there an illustration near the start?";
    const asked = (request: ChatRequest) => isCompanion(request) && lastUserText(request).includes(asking);
    const images = (request: ChatRequest) => {
      const listed = toolResult(request, "list_book_images");
      return listed ? (JSON.parse(listed) as { items: { image: unknown }[] }).items : [];
    };
    const lookUp = (name: string) => ({
      toolCalls: [{ name: "get_host_capabilities", arguments: { catalog: "tools", query: name } }],
    });
    let section = 0;
    let version = "";
    model.respond((request) => asked(request) && !hasToolResult(request, "get_toc"), {
      toolCalls: [{ name: "get_toc", arguments: { view: "navigation" } }],
    });
    model.respond(
      (request) => asked(request) && hasToolResult(request, "get_toc") && !images(request).length,
      (request) => {
        if (!request.tools.includes("list_book_images")) return lookUp("list_book_images");
        version ||= /"contentVersion":\s*"([^"]+)"/.exec(toolResult(request, "get_toc") ?? "")?.[1] ?? "";
        return {
          toolCalls: [{ name: "list_book_images", arguments: { contentVersion: version, sectionIndex: section++ } }],
        };
      },
    );
    model.respond(
      (request) => asked(request) && images(request).length > 0 && !hasToolResult(request, "present_book_image"),
      (request) =>
        request.tools.includes("present_book_image")
          ? {
              toolCalls: [
                {
                  name: "present_book_image",
                  arguments: { image: images(request)[0]!.image, caption: "The first plate" },
                },
              ],
            }
          : lookUp("present_book_image"),
    );
    model.respond((request) => asked(request) && hasToolResult(request, "present_book_image"), { text: "This one." });

    await goTo(app, "Library");
    await openBook(app, BOOKS.karamazov.title);
    await showReaderControls(app);
    await app.getByRole("button", { name: "Chat" }).click();
    const chat = app.getByRole("region", { name: "Chat" });
    await chat.getByRole("textbox", { name: "Message" }).fill(asking);
    await chat.getByRole("button", { name: "Send" }).click();
    await expect(chat.getByRole("paragraph").filter({ hasText: "This one." })).toBeVisible({ timeout: 30_000 });
    const picture = chat.getByRole("img", { name: "The first plate" });
    await expect(picture).toBeVisible();
    assert((await pictureOf(picture)).width).toBeGreaterThan(50);
    await chat.getByRole("button", { name: "Open image: The first plate" }).click();
    await expect(app.getByRole("dialog", { name: "The first plate" })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(picture).toBeVisible();
  });

  test("sends the model nothing the tests did not script", () => {
    assert(model.unscripted.map(lastUserText)).toEqual([]);
  });
});
