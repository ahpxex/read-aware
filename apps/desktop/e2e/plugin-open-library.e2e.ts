/**
 * Open Library looks a book up in its catalogue. The plugin only reaches
 * Open Library's own origins, so the test sends them to a local catalogue
 * (`FakeWeb.routeOrigins`); nothing leaves the machine.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, isLibrarian } from "./ai";
import { type ChatRequest, FakeModel, hasToolResult, lastUserText, toolResult } from "./fake-model";
import { FakeWeb } from "./fake-web";
import { png } from "./images";
import { launchReadAware } from "./readaware";
import { BOOKS, closeDetails, closeSettings, coverOf, goTo, openDetails, openSettingsPage, STORED_COVER } from "./ui";

describe("the Open Library plugin", () => {
  let app: LaunchedApp;
  const web = FakeWeb.start();
  web.route("GET /search.json", () =>
    Response.json({
      docs: [
        {
          key: "/works/OL1W",
          title: "Refactoring",
          subtitle: "Improving the Design of Existing Code",
          author_name: ["Martin Fowler"],
          first_publish_year: 1999,
          ratings_average: 4.25,
          ratings_count: 120,
          number_of_pages_median: 448,
          subject: ["Software refactoring", "Object-oriented programming"],
          cover_i: 12345,
        },
      ],
    }),
  );
  web.route("GET /works/OL1W.json", () => Response.json({ description: "How to improve code that already works." }));
  web.route(
    "GET /b/id/12345-L.jpg",
    () => new Response(png(200, 300, [180, 90, 40]), { headers: { "content-type": "image/png" } }),
  );

  // The web search the Agent uses for what the catalogue does not know.
  web.route("POST /search", () =>
    Response.json({
      results: [
        {
          title: "A More Beautiful Question",
          url: "https://www.bloomsbury.com/a-more-beautiful-question/",
          content: "Published by Bloomsbury USA. On the power of inquiry to spark breakthrough ideas.",
        },
      ],
    }),
  );
  web.route("POST /extract", ({ body }) => {
    const { urls } = JSON.parse(body) as { urls: string | string[] };
    return Response.json({ results: [urls].flat().map((url) => ({ url, raw_content: "A page of the web." })) });
  });
  const model = FakeModel.start();
  answerBackgroundWork(model);

  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file] });
    await web.routeOrigins(app, [
      "https://openlibrary.org",
      "https://covers.openlibrary.org",
      "https://api.tavily.com",
    ]);
  });
  afterAll(async () => {
    await app?.close();
    await web.stop();
    await model.stop();
  });

  /** Looks up every book on the shelf, and leaves what was found open. */
  async function lookUpAll(): Promise<Locator> {
    await app.getByRole("button", { name: "More", exact: true }).click();
    await app.getByRole("button", { name: "Select books" }).click();
    await app.getByRole("button", { name: "Select all" }).click();
    await app.getByRole("button", { name: "More actions" }).click();
    await app.getByRole("menuitem", { name: "Look up in Open Library" }).click();
    return app.getByRole("dialog", { name: "Open Library" });
  }

  test("finds a book in its catalogue and gives it the catalogue's details and cover", async () => {
    // The fixture's images were stripped: the shelf paints a placeholder.
    const shelfCover = coverOf(app, BOOKS.refactoring.title).locator("img[src]");
    await expect(shelfCover).toHaveCount(0);

    const details = await openDetails(app, BOOKS.refactoring.title);
    await details.getByRole("button", { name: /^Information/ }).click();
    await details.getByRole("button", { name: "Look up with Open Library" }).click();

    await expect(details.getByRole("heading", { name: "From Open Library" })).toBeVisible();
    for (const [label, value] of [
      ["First published", "1999"],
      ["Pages", "448"],
      ["Rating", "4.25"],
      ["Number of ratings", "120"],
      ["Web page", "openlibrary.org/works/OL1W"],
    ] as const) {
      await expect(details.getByText(label, { exact: true })).toBeVisible();
      await expect(details.getByText(value, { exact: true })).toBeVisible();
    }
    await expect(details.getByText("Subjects · From Open Library", { exact: true })).toBeVisible();
    await expect(details.getByText("Object-oriented programming", { exact: true })).toBeVisible();

    // It asked for this book by title and author, then its work and cover.
    const [search] = web.requested("/search.json");
    assert(search?.query.get("title")).toBe(BOOKS.refactoring.title);
    assert(search?.query.get("author")).toBe(BOOKS.refactoring.author);
    assert(web.requested("/works/OL1W.json")).not.toHaveLength(0);
    assert(web.requested("/b/id/12345-L.jpg")).not.toHaveLength(0);
    await details.getByRole("button", { name: "Back to book details" }).click();
    await closeDetails(app);

    // A book without a cover of its own shows the catalogue's at once.
    await expect(shelfCover).toHaveAttribute("src", STORED_COVER);
    const width = await shelfCover.evaluate(async (image) => {
      await (image as HTMLImageElement).decode();
      return (image as HTMLImageElement).naturalWidth;
    });
    assert(width).toBe(200);
  });

  test("looks up the books selected on the shelf together", async () => {
    const asked = web.requested("/search.json").length;
    const dialog = await lookUpAll();
    // The catalogue knows one of the two, and the view says what it knows.
    await expect(dialog.getByText("Details found: 1 of 2")).toBeVisible();
    await expect(
      dialog.getByText("Rating 4.25 · Pages 448 · First published 1999 · Description · Subjects · Cover"),
    ).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Not in Open Library" })).toBeVisible();
    await expect(dialog.getByText(BOOKS.berger.title)).toBeVisible();
    assert(web.requested("/search.json").length).toBeGreaterThan(asked + 1);

    // The other is handed to the Agent: its question waits in a new conversation, unsent.
    await dialog.getByRole("button", { name: "Ask the Agent" }).click();
    await expect(dialog).toHaveCount(0);
    const message = app.getByRole("main").getByRole("textbox", { name: "Message" });
    await expect(message).toBeVisible();
    await expect(message).toHaveValue(
      new RegExp(`^Open Library doesn’t have these books\\.[^]*\\n- ${BOOKS.berger.title.source.slice(1)}`),
    );
  });

  test("the Agent, sent the question, searches the web and fills in the book", async () => {
    await connectModel(app, model);
    const settings = await openSettingsPage(app, "AI", "Web search");
    await settings.getByRole("combobox", { name: "Search provider" }).click();
    await app.getByRole("option", { name: "Tavily" }).click();
    await settings.getByRole("textbox", { name: "Search API key" }).fill("tvly-understudy-fake");
    await settings.getByRole("button", { name: "Test connection", exact: true }).click();
    await expect(settings.getByRole("status")).toBeVisible();
    await closeSettings(app);

    const asks = (request: ChatRequest) => isLibrarian(request) && lastUserText(request).startsWith("Open Library");
    /** One step of the turn: once all of `after` have answered and `name` has not, loading the tool first. */
    const step = (name: string, after: string[], arguments_: (request: ChatRequest) => Record<string, unknown>) =>
      model.respond(
        (request) =>
          asks(request) && !hasToolResult(request, name) && after.every((tool) => hasToolResult(request, tool)),
        (request) => ({
          toolCalls: [
            request.tools.includes(name)
              ? { name, arguments: arguments_(request) }
              : { name: "get_host_capabilities", arguments: { catalog: "tools", query: name } },
          ],
        }),
      );
    step("list_books", [], () => ({}));
    step("web_search", ["list_books"], () => ({ query: "沃伦·贝格尔 如何用提问解决问题 publisher" }));
    step("edit_book_metadata", ["list_books", "web_search"], (request) => {
      const { books } = JSON.parse(toolResult(request, "list_books")!) as { books: { id: string; title: string }[] };
      // What the search answered is what the book gets.
      const publisher = /Published by (Bloomsbury USA)/.exec(toolResult(request, "web_search")!)![1];
      const bookId = books.find(({ title }) => BOOKS.berger.title.test(title))!.id;
      return { bookId, fields: { publisher, description: "On the power of inquiry." } };
    });
    model.respond((request) => asks(request) && hasToolResult(request, "edit_book_metadata"), {
      text: "I found its publisher and filled it in.",
    });

    await goTo(app, "Library");
    await (await lookUpAll()).getByRole("button", { name: "Ask the Agent" }).click();
    const main = app.getByRole("main");
    await expect(main.getByRole("textbox", { name: "Message" })).toHaveValue(/^Open Library doesn’t have these books/);
    // Nothing is asked of the model until the reader sends it.
    assert(model.requests.filter(asks)).toEqual([]);
    await main.getByRole("button", { name: "Send" }).click();
    await expect(main.getByRole("paragraph").filter({ hasText: "I found its publisher" })).toBeVisible();
    assert(web.requested("/search").length).toBeGreaterThan(1);

    await goTo(app, "Library");
    // The shelf kept the selection while the reader was away.
    await app.getByRole("button", { name: "Done", exact: true }).click();
    const details = await openDetails(app, BOOKS.berger.title);
    const information = details.getByRole("button", { name: /^Information: .*Bloomsbury USA/ });
    await expect(information).toBeVisible();
    await information.click();
    await expect(details.getByText("On the power of inquiry.")).toBeVisible();
    await details.getByRole("button", { name: "Back to book details" }).click();
    await closeDetails(app);
    assert(model.unscripted).toEqual([]);
  });
});
