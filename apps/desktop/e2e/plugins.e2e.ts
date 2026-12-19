import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { type App, expect, type LaunchedApp } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, systemStarts } from "./ai";
import { FakeModel, lastUserText } from "./fake-model";
import { FakeWeb, rssFeed, silentWav } from "./fake-web";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  backToShelf,
  bookPage,
  closeSettings,
  coverOf,
  goToChapter3,
  openBook,
  openReaderPanel,
  openSettings,
  showReaderControls,
} from "./ui";

const BUILT_IN = [
  "Calibre Import",
  "Dictionary",
  "Editorial Themes",
  "Image Background",
  "Open Library",
  "RSS Reader",
  "Sentence Reader",
  "TTS Voices",
  "WebDAV Sync",
];

/**
 * Replaces the webview's speech synthesis with a silent recorder, so read
 * aloud can never fall back to the system voice audibly during a test. It
 * returns the texts the app asked the system voice to speak.
 */
async function silenceSystemVoice(app: App): Promise<() => Promise<string[]>> {
  await app.evaluate(() => {
    const spoken: string[] = [];
    (window as unknown as { __understudySpoken: string[] }).__understudySpoken = spoken;
    window.speechSynthesis.speak = (utterance) => {
      spoken.push(utterance.text);
      setTimeout(() => {
        utterance.onstart?.(new SpeechSynthesisEvent("start", { utterance }));
        utterance.onend?.(new SpeechSynthesisEvent("end", { utterance }));
      }, 10);
    };
    window.speechSynthesis.cancel = () => {};
  });
  return () => app.evaluate(() => (window as unknown as { __understudySpoken: string[] }).__understudySpoken);
}

/** Jumps the open book to chapter 3 through the table of contents. */
describe("the built-in plugins", () => {
  let app: LaunchedApp;
  const model = FakeModel.start();
  answerBackgroundWork(model);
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
  web.route("POST /v1/audio/speech", () => silentWav());

  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
    await web.stop();
  });

  test("are all installed and on", async () => {
    const settings = await openSettings(app, "Plugins");
    const installed = settings.getByRole("tabpanel", { name: "Installed" });
    for (const name of BUILT_IN) {
      await expect(installed.getByRole("switch", { name: `Enable ${name}`, exact: true })).toBeChecked();
    }
    await closeSettings(app);
  });

  test("take their contributions away when turned off, and back when turned on", async () => {
    await openBook(app, BOOKS.refactoring.title);
    await showReaderControls(app);
    const sentenceMode = app.getByRole("button", { name: "Start reading by sentence or paragraph" });
    await expect(sentenceMode).toBeVisible();

    // The switch follows the plugin, which stops and starts after the click.
    let toggle = (await openSettings(app, "Plugins")).getByRole("switch", { name: "Enable Sentence Reader" });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await closeSettings(app);
    await showReaderControls(app);
    await expect(sentenceMode).toHaveCount(0);

    toggle = (await openSettings(app, "Plugins")).getByRole("switch", { name: "Enable Sentence Reader" });
    await toggle.click();
    await expect(toggle).toBeChecked();
    await closeSettings(app);
    await showReaderControls(app);
    await expect(sentenceMode).toBeVisible();
  });

  test("dress the app in an editorial theme", async () => {
    const settings = await openSettings(app, "Theme");
    await settings.getByRole("button", { name: "Gutenberg", exact: true }).click();
    await expect(settings.getByRole("button", { name: "Gutenberg", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(app.locator("html")).toHaveAttribute("data-skin", "plugin:editorial-themes:gutenberg");
    await settings.getByRole("button", { name: "System", exact: true }).click();
    await expect(app.locator("html[data-skin]")).toHaveCount(0);
    await closeSettings(app);
  });

  test("look a word up in the dictionary, in the context it was read in", async () => {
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

  test("read by sentence, aloud, through the configured voice", async () => {
    const spokenBySystem = await silenceSystemVoice(app);
    const settings = await openSettings(app, "Plugins");
    await settings.getByRole("button", { name: /^TTS Voices/ }).click();
    await expect(settings.getByRole("combobox", { name: "Provider" })).toHaveText("Custom / local (OpenAI-compatible)");
    const endpoint = settings.getByRole("textbox", { name: "Custom endpoint" });
    await endpoint.fill(web.url("/v1/audio/speech"));
    await settings.getByRole("textbox", { name: "Voice" }).fill("understudy-voice");
    await endpoint.press("Tab");
    await closeSettings(app);

    await showReaderControls(app);
    await app.getByRole("button", { name: "Start reading by sentence or paragraph" }).click();
    const bar = app.getByRole("toolbar", { name: "Read by sentence or paragraph" });
    await bar.getByRole("button", { name: "Read aloud" }).click();
    // The voice reads the chapter from its first sentence on, one request a sentence.
    await expect(async () => {
      const spoken = web
        .requested("/v1/audio/speech")
        .map((request) => JSON.parse(request.body) as { input: string; voice?: string });
      assert(spoken.slice(0, 2).map((request) => request.input)).toEqual([
        "Chapter 3 Bad Smells in Code",
        "by Kent Beck and Martin Fowler",
      ]);
      assert(spoken[0]?.voice).toBe("understudy-voice");
    }).toPass();
    await bar.getByRole("button", { name: /^(Stop|Pause)/ }).click();
    await bar.getByRole("button", { name: "Exit reading by sentence or paragraph" }).click();
    await expect(bar).toHaveCount(0);
    assert(await spokenBySystem()).toEqual([]);
  });

  test("subscribe to a feed and read its articles as a book", async () => {
    await backToShelf(app);
    await app.keyboard.press("ControlOrMeta+K");
    const palette = app.getByRole("dialog", { name: "Search books, collections, commands…" });
    await palette.getByRole("searchbox").fill("RSS");
    await palette.getByRole("button", { name: "RSS: subscriptions RSS Reader" }).click();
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

  test("unsubscribe a feed whose book leaves the shelf, and subscribe to it again", async () => {
    // Removing the book from the shelf releases the plugin's hold on it, so
    // the feed goes with it and a new subscription makes a new book rather
    // than pointing at the one that is gone.
    await app.getByRole("button", { name: /^Remove Night Shift Notes/ }).click();
    await app
      .getByRole("dialog", { name: "Remove book?" })
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await expect(app.getByRole("status").filter({ hasText: "Unsubscribed “Night Shift Notes”" })).toBeVisible();
    await expect(coverOf(app, "Night Shift Notes")).toHaveCount(0);

    await app.keyboard.press("ControlOrMeta+K");
    const palette = app.getByRole("dialog", { name: "Search books, collections, commands…" });
    await palette.getByRole("searchbox").fill("RSS");
    await palette.getByRole("button", { name: "RSS: subscriptions RSS Reader" }).click();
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
