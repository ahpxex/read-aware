import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { FakeWeb, rssFeed } from "./fake-web";
import { launchReadAware } from "./readaware";
import { backToShelf, bookPage, coverOf, openBook, openReaderPanel } from "./ui";

describe("the RSS Reader plugin", () => {
  let app: LaunchedApp;
  const web = FakeWeb.start();
  web.route(
    "GET /feeds/night-shift.xml",
    rssFeed("Night Shift Notes", [
      {
        title: "First Light",
        link: "https://example.org/first",
        date: "2026-12-14T08:00:00Z",
        html: "<p>The first article of the feed.</p>",
      },
      {
        title: "Second Wind",
        link: "https://example.org/second",
        date: "2026-12-15T08:00:00Z",
        html: "<p>The second article of the feed.</p>",
      },
    ]),
  );
  beforeAll(async () => {
    app = await launchReadAware();
  });
  afterAll(async () => {
    await app?.close();
    await web.stop();
  });

  test("subscribes to a feed and reads its articles as a book", async () => {
    await app.keyboard.press("ControlOrMeta+K");
    const palette = app.getByRole("dialog", { name: "Search books, collections, commands…" });
    await palette.getByRole("combobox").fill("RSS");
    await palette.getByRole("option", { name: "RSS: subscriptions RSS Reader" }).click();
    const rss = app.getByRole("dialog", { name: "RSS Reader" });
    await rss.getByRole("button", { name: "Add feed" }).click();
    await rss.getByRole("textbox", { name: "Feed URL" }).fill(web.url("/feeds/night-shift.xml"));
    await rss.getByRole("button", { name: "Subscribe" }).click();
    await expect(app.getByRole("status").filter({ hasText: "Subscribed to “Night Shift Notes”" })).toBeVisible();
    await expect(rss.getByRole("button", { name: /^Night Shift Notes .* 2 articles/ })).toBeVisible();
    await rss.getByRole("button", { name: "Close" }).click();
    assert(web.requested("/feeds/night-shift.xml").length).toBeGreaterThan(0);

    await openBook(app, coverOf(app, "Night Shift Notes"));
    await expect(bookPage(app).getByRole("heading", { name: "First Light" })).toBeInViewport();
    await expect(bookPage(app).getByText("The first article of the feed.")).toBeVisible();
    const contents = await openReaderPanel(app, "Table of contents");
    await contents.getByRole("button", { name: "Second Wind", exact: true }).click();
    await expect(bookPage(app).getByText("The second article of the feed.")).toBeInViewport();
    await backToShelf(app);
  });

  test("unsubscribes a feed whose book leaves the shelf, and subscribes to it again", async () => {
    // Removing the book from the shelf releases the plugin's hold on it, so
    // the feed goes with it and a new subscription makes a new book rather
    // than pointing at the one that is gone.
    await app.getByRole("button", { name: /^Remove Night Shift Notes/ }).click();
    await app
      .getByRole("dialog", { name: "Remove book?" })
      .getByRole("button", { name: "Remove book", exact: true })
      .click();
    await expect(app.getByRole("status").filter({ hasText: "Unsubscribed “Night Shift Notes”" })).toBeVisible();
    await expect(coverOf(app, "Night Shift Notes")).toHaveCount(0);

    await app.keyboard.press("ControlOrMeta+K");
    const palette = app.getByRole("dialog", { name: "Search books, collections, commands…" });
    await palette.getByRole("combobox").fill("RSS");
    await palette.getByRole("option", { name: "RSS: subscriptions RSS Reader" }).click();
    const rss = app.getByRole("dialog", { name: "RSS Reader" });
    await expect(rss.getByRole("button", { name: /^Night Shift Notes/ })).toHaveCount(0);
    await rss.getByRole("button", { name: "Add feed" }).click();
    await rss.getByRole("textbox", { name: "Feed URL" }).fill(web.url("/feeds/night-shift.xml"));
    await rss.getByRole("button", { name: "Subscribe" }).click();
    await expect(rss.getByRole("button", { name: /^Night Shift Notes .* 2 articles/ })).toBeVisible();
    await rss.getByRole("button", { name: "Close" }).click();

    await openBook(app, coverOf(app, "Night Shift Notes"));
    await expect(bookPage(app).getByText("The first article of the feed.")).toBeVisible();
    await backToShelf(app);
  });
});
