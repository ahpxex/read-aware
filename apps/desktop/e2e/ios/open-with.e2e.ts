import { afterAll, describe, expect as assert, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { type DeviceApp, expect } from "@ahpx/understudy";
import { shareFromIosFiles } from "../hand-over";
import { launchReadAwareOnIos, MOBILE_IDENTIFIER, testSimulator } from "../mobile";
import { openWithSuite } from "../open-with";
import { bookPage, BOOKS, coverOf } from "../ui";

openWithSuite({
  platform: "the iOS simulator",
  launch: launchReadAwareOnIos,
  ways: [{ verb: "shares", hand: shareFromIosFiles }],
});

describe("the copy iOS makes of a shared book", () => {
  let app: DeviceApp;
  afterAll(() => app?.close());

  test("does not stay beside the one in the library", async () => {
    app = await launchReadAwareOnIos();
    await shareFromIosFiles(BOOKS.berger.file);
    await expect(bookPage(app).locator("body > *").first()).toBeAttached({ timeout: 30_000 });
    const container = await (await testSimulator()).dataContainer(MOBILE_IDENTIFIER);
    const copies = () =>
      readdirSync(container, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith("berger.epub"));
    assert(copies().filter((path) => path.includes("Inbox"))).toEqual([]);
    // One still held for the import goes with the next launch.
    app = await app.restart();
    await expect(coverOf(app, BOOKS.berger.title)).toBeVisible();
    assert(copies().map((path) => join("…", path))).toEqual([]);
  });
});
