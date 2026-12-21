/**
 * Open Library looks a book up in its catalogue. The plugin only reaches
 * Open Library's own origins, so the test sends them to a local catalogue
 * (`FakeWeb.routeOrigins`); nothing leaves the machine.
 */
import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { FakeWeb } from "./fake-web";
import { png } from "./images";
import { launchReadAware } from "./readaware";
import { BOOKS, closeDetails, coverOf, openDetails } from "./ui";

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

  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
    await web.routeOrigins(app, ["https://openlibrary.org", "https://covers.openlibrary.org"]);
  });
  afterAll(async () => {
    await app?.close();
    await web.stop();
  });

  test("finds a book in its catalogue and gives it the catalogue's details and cover", async () => {
    // The fixture's images were stripped: the shelf paints a placeholder.
    const shelfCover = coverOf(app, BOOKS.refactoring.title).locator("img[src]");
    await expect(shelfCover).toHaveCount(0);

    const details = await openDetails(app, BOOKS.refactoring.title);
    await details.getByRole("button", { name: /^Information/ }).click();
    await details.getByRole("button", { name: "Look up with Open Library" }).click();

    for (const [label, value] of [
      ["First published · From Open Library", "1999"],
      ["Pages · From Open Library", "448"],
      ["Open Library rating · From Open Library", "4.25"],
      ["Open Library ratings · From Open Library", "120"],
      ["Open Library page · From Open Library", "https://openlibrary.org/works/OL1W"],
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
    await expect(shelfCover).toHaveAttribute("src", /^rablob:\/\/localhost\/cover\//);
    const width = await shelfCover.evaluate(async (image) => {
      await (image as HTMLImageElement).decode();
      return (image as HTMLImageElement).naturalWidth;
    });
    assert(width).toBe(200);
  });
});
