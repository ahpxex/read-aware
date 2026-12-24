import { afterAll, describe, test } from "bun:test";
import { type DeviceApp, expect } from "@ahpx/understudy";
import { clearAndroidDownloads, openInAndroidApp, shareFromAndroidFiles } from "../hand-over";
import { launchReadAwareOnAndroid } from "../mobile";
import { openWithSuite } from "../open-with";
import { BOOKS } from "../ui";

openWithSuite({
  platform: "the Android emulator",
  launch: launchReadAwareOnAndroid,
  ways: [
    { verb: "opens", hand: openInAndroidApp },
    { verb: "shares", hand: shareFromAndroidFiles },
  ],
  cleanUp: clearAndroidDownloads,
});

describe("ReadAware from the list of recent apps", () => {
  let app: DeviceApp;
  afterAll(async () => {
    await app?.close();
    await clearAndroidDownloads([BOOKS.berger.file]);
  });

  test("starts on the shelf, not with the book it was once opened with", async () => {
    // The system starts a task anew with the request it was first started
    // with, marked as history: that book was dealt with then.
    const LAUNCHED_FROM_HISTORY = 0x00100000;
    app = await launchReadAwareOnAndroid({
      startedBy: () => openInAndroidApp(BOOKS.berger.file, LAUNCHED_FROM_HISTORY),
    });
    await expect(app.getByRole("heading", { name: "Import your first book" })).toBeVisible();
    // An open that was on its way would have arrived by now.
    await Bun.sleep(3_000);
    await expect(app.getByRole("heading", { name: "Import your first book" })).toBeVisible();
  });
});
