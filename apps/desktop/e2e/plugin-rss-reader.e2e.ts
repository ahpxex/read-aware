import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { type App, expect, type LaunchedApp, test } from "@ahpx/understudy";
import { FakeWeb, rssFeed } from "./fake-web";
import { freeOrigin, LocalRelay } from "./local-relay";
import { launchReadAware } from "./readaware";
import { connectRelayAccount, storedInTheClear } from "./sync";
import { backToShelf, bookPage, coverOf, openBook, openReaderPanel, openSettings } from "./ui";

const NIGHT_SHIFT = rssFeed("Night Shift Notes", [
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
]);

/** Opens the subscriptions from the command palette. */
async function openSubscriptions(app: App) {
  await app.keyboard.press("ControlOrMeta+K");
  const palette = app.getByRole("dialog", { name: "Search books, collections, commands…" });
  await palette.getByRole("combobox").fill("RSS");
  await palette.getByRole("option", { name: "RSS: subscriptions RSS Reader" }).click();
  return app.getByRole("dialog", { name: "RSS Reader" });
}

describe("the RSS Reader plugin", () => {
  let app: LaunchedApp;
  const web = FakeWeb.start();
  web.route("GET /feeds/night-shift.xml", NIGHT_SHIFT);
  beforeAll(async () => {
    app = await launchReadAware();
  });
  afterAll(async () => {
    await app?.close();
    await web.stop();
  });

  test("subscribes to a feed and reads its articles as a book", async () => {
    const rss = await openSubscriptions(app);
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

    const rss = await openSubscriptions(app);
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

describe("subscriptions on two devices of one account", () => {
  let relay: LocalRelay;
  let first: LaunchedApp;
  let second: LaunchedApp;
  const web = FakeWeb.start();
  web.route("GET /feeds/night-shift.xml", NIGHT_SHIFT);
  const connect = (app: App, account: "new" | "existing") =>
    connectRelayAccount(app, account, {
      account: (on) => openSettings(on, "Account"),
      sync: (on) => openSettings(on, "Data & Sync"),
    });
  beforeAll(async () => {
    relay = await LocalRelay.start({ origin: await freeOrigin() });
    [first, second] = await Promise.all([
      launchReadAware({ relay: relay.origin }),
      launchReadAware({ relay: relay.origin }),
    ]);
    await connect(first, "new");
    await connect(second, "existing");
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
    await relay?.stop();
    await web.stop();
  });

  test("a feed subscribed to on one device is listed on the other, and its book opens there", async () => {
    const waiting = await openSubscriptions(second);
    await expect(waiting.getByText(/^No subscriptions yet\./)).toBeVisible();

    const rss = await openSubscriptions(first);
    await rss.getByRole("button", { name: "Add feed" }).click();
    await rss.getByRole("textbox", { name: "Feed URL" }).fill(web.url("/feeds/night-shift.xml"));
    await rss.getByRole("button", { name: "Subscribe" }).click();
    await expect(rss.getByRole("button", { name: /^Night Shift Notes .* 2 articles/ })).toBeVisible();
    await rss.getByRole("button", { name: "Close" }).click();

    // The list open on the other device takes the feed in by itself.
    await expect(waiting.getByRole("button", { name: /^Night Shift Notes/ })).toBeVisible({ timeout: 30_000 });
    await waiting.getByRole("button", { name: "Close" }).click();
    await expect(coverOf(second, "Night Shift Notes")).toHaveCount(1);
    await openBook(second, coverOf(second, "Night Shift Notes"));
    await expect(bookPage(second).getByText("The first article of the feed.")).toBeVisible();
    await backToShelf(second);
    // It is the same book, not one for each device.
    await expect(coverOf(first, "Night Shift Notes")).toHaveCount(1);
    assert(storedInTheClear(relay.storedFiles(), ["Night Shift Notes", "/feeds/night-shift.xml"])).toEqual([]);
  });

  test("unsubscribed on the other device, it leaves the first one too", async () => {
    const rss = await openSubscriptions(second);
    await rss.getByRole("button", { name: /^Night Shift Notes .* 2 articles/ }).click();
    await rss.getByRole("button", { name: "More actions" }).click();
    await second.getByRole("menuitem", { name: "Unsubscribe" }).click();
    await expect(second.getByRole("status").filter({ hasText: "Unsubscribed “Night Shift Notes”" })).toBeVisible();
    await expect(coverOf(first, "Night Shift Notes")).toHaveCount(0, { timeout: 30_000 });
    const onFirst = await openSubscriptions(first);
    await expect(onFirst.getByRole("button", { name: /^Night Shift Notes/ })).toHaveCount(0, { timeout: 30_000 });
  });
});
