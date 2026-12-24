/**
 * Books that another app hands to a phone's ReadAware (hand-over.ts), for the
 * iOS simulator and the Android emulator: e2e/ios and e2e/android call
 * `openWithSuite`. Whoever opens a book in ReadAware wants to read it, so it
 * goes on the shelf and opens, whether ReadAware was running or not.
 */
import { afterAll, beforeAll, describe, test } from "bun:test";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DeviceApp, expect } from "@ahpx/understudy";
import { FORMAT_BOOKS, writeFormatBooks } from "./format-fixtures";
import type { MobileLaunchOptions } from "./mobile";
import { backToShelf, BOOKS, bookPage, coverOf } from "./ui";

export interface HandOver {
  /** How the other app does it, as the test names it: "shares". */
  verb: string;
  hand: (file: string) => Promise<void>;
}

export function openWithSuite(options: {
  platform: string;
  launch: (options?: MobileLaunchOptions) => Promise<DeviceApp>;
  /** The ways this system hands a book over; every one is tried with the app running and not. */
  ways: HandOver[];
  /** Removes the books the suite put on the device. */
  cleanUp?: (files: string[]) => Promise<void>;
}): void {
  const { platform, launch, ways, cleanUp } = options;
  const directory = mkdtempSync(join(tmpdir(), "readaware-e2e-open-with-"));
  // What a reader's download is called, not what the book is.
  const berger = join(directory, "a-download.epub");
  copyFileSync(BOOKS.berger.file, berger);
  let fb2 = "";
  beforeAll(async () => {
    fb2 = (await writeFormatBooks(directory)).fb2;
  });
  afterAll(async () => {
    await cleanUp?.([berger, fb2]);
    rmSync(directory, { recursive: true, force: true });
  });

  /** The book is open in the reader. */
  const expectOpened = async (app: DeviceApp) => {
    await expect(app.getByRole("navigation", { name: "Primary navigation" })).toHaveCount(0, { timeout: 30_000 });
    await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 20_000 });
  };

  for (const { verb, hand } of ways) {
    describe(`another app ${verb} a book on ${platform}`, () => {
      let app: DeviceApp;
      afterAll(() => app?.close());

      test("ReadAware is not running: it starts with the book open", async () => {
        app = await launch({ startedBy: () => hand(berger) });
        await expectOpened(app);
        await backToShelf(app);
        await expect(coverOf(app, BOOKS.berger.title)).toHaveCount(1);
      });

      test("ReadAware is running: it opens the book, in a format only ReadAware tells the system about", async () => {
        await hand(fb2);
        await expectOpened(app);
        await backToShelf(app);
        await expect(coverOf(app, FORMAT_BOOKS.fb2.title)).toHaveCount(1);
      });

      test("a book that is on the shelf already opens, and is there once", async () => {
        await hand(berger);
        await expectOpened(app);
        await backToShelf(app);
        await expect(coverOf(app, BOOKS.berger.title)).toHaveCount(1);
      });
    });
  }
}
