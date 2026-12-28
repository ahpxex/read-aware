/**
 * The clipboard is the user's, on the machine the tests run on: an instance's
 * page writes the text it copies here instead, and the test reads it back.
 */
import type { App } from "@ahpx/understudy";

type CopyingPage = { __copied__?: string[] };

/** Takes the place of the page's text clipboard, for as long as the page lives. */
export async function standInForClipboard(app: App): Promise<void> {
  await app.evaluate(() => {
    const copied: string[] = [];
    (window as unknown as CopyingPage).__copied__ = copied;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          copied.push(text);
          return Promise.resolve();
        },
      },
    });
  });
}

/** What the page copied since it was last asked, oldest first. */
export function copiedTexts(app: App): Promise<string[]> {
  return app.evaluate(() => (window as unknown as CopyingPage).__copied__?.splice(0) ?? []);
}
