import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { type App, expect, type LaunchedApp } from "@ahpx/understudy";
import { FakeWeb, silentWav } from "./fake-web";
import { launchReadAware } from "./readaware";
import { BOOKS, closeSettings, goToChapter3, openBook, openSettings, showReaderControls } from "./ui";

/**
 * Replaces the webview's speech synthesis with a silent recorder, so read
 * aloud can never fall back to the system voice audibly during a test. It
 * returns the texts the app asked the system voice to speak. Linux's webview
 * has no speech synthesis at all, so there is nothing to silence there.
 */
async function silenceSystemVoice(app: App): Promise<() => Promise<string[]>> {
  await app.evaluate(() => {
    const spoken: string[] = [];
    (window as unknown as { __understudySpoken: string[] }).__understudySpoken = spoken;
    if (!("speechSynthesis" in window)) return;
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

describe("the Read-aloud Voices plugin", () => {
  let app: LaunchedApp;
  const web = FakeWeb.start();
  web.route("POST /v1/audio/speech", () => silentWav());
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(async () => {
    await app?.close();
    await web.stop();
  });

  test("reads by sentence, aloud, through the configured voice", async () => {
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    const spokenBySystem = await silenceSystemVoice(app);
    const settings = await openSettings(app, "Plugins");
    await settings.getByRole("button", { name: /^Read-aloud Voices/ }).click();
    await expect(settings.getByRole("combobox", { name: "Provider" })).toHaveText("Custom / local (OpenAI-compatible)");
    const endpoint = settings.getByRole("textbox", { name: "Server address" });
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
});
