/**
 * A folder a reader hands to a plugin on a phone, for the iOS simulator and the
 * Android emulator: e2e/ios and e2e/android call `pluginFoldersSuite` with
 * their folders (handed-folders.ts). A phone reaches such a folder in its own
 * way (a bookmark, a document tree), so the system's own picker is used, and
 * the files are read where the system keeps them. What the plugin writes is
 * covered on a desktop, by plugin-folder-notes.e2e.ts.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { type DeviceApp, expect, test } from "@ahpx/understudy";
import type { HandedFolders } from "./handed-folders";
import { installOnPhone } from "./marketplace";
import type { MobileLaunchOptions } from "./mobile";
import { BOOKS, closeSettings, DILEMMA, FIRST_EDITION, highlight, openPhoneSettings } from "./ui";

const NAME = "Notes in a Folder";
const FOLDER = "ReadAware E2E Vault";
const FILE = "Refactoring_ Improving the Design of Existing Code.md";

export function pluginFoldersSuite(options: {
  platform: string;
  launch: (options?: MobileLaunchOptions) => Promise<DeviceApp>;
  folders: HandedFolders;
}): void {
  const { platform, launch, folders } = options;

  describe(`a folder handed to a plugin on ${platform}`, () => {
    let app: DeviceApp;
    const written = (text: string | RegExp) =>
      expect(async () => assert(await folders.read(FOLDER, FILE)).toMatch(text)).toPass({ timeout: 30_000 });
    const openPage = async () => {
      // The book just left still slides away with a menu of its own.
      await expect(app.getByRole("button", { name: "More" })).toHaveCount(1);
      const settings = await openPhoneSettings(app, "Plugins");
      await settings.getByRole("button", { name: new RegExp(`^${NAME}`) }).click();
      await expect(settings.getByRole("heading", { name: NAME, level: 1 })).toBeAttached();
      return settings;
    };

    beforeAll(async () => {
      app = await launch({ library: [BOOKS.refactoring.file] });
      await folders.make(FOLDER);
      await installOnPhone(app, "folder-notes", NAME);
    });
    afterAll(async () => {
      await app?.close();
      await folders.remove(FOLDER);
    });

    test("a picker the reader closes hands over nothing", async () => {
      const page = await openPage();
      await page.getByRole("button", { name: "Choose folder…" }).click();
      await folders.cancel();
      await expect(page.getByRole("button", { name: "Choose folder…" })).toBeEnabled();
      await expect(page.getByRole("button", { name: /^Take back/ })).toHaveCount(0);
      await closeSettings(app);
    });

    test("the folder chosen in the system’s picker gets a file for the book with notes", async () => {
      await highlight(app, DILEMMA, "Now comes the dilemma");
      const page = await openPage();
      await page.getByRole("button", { name: "Choose folder…" }).click();
      await folders.choose(FOLDER);
      await expect(page.getByRole("button", { name: `Take back ${FOLDER}` })).toBeVisible();
      await written(/^> Now comes the dilemma\b/m);
      assert(await folders.list(FOLDER)).toEqual([FILE]);
      await expect(page.getByText("Last updated")).toBeVisible();
      await closeSettings(app);
    });

    test("after a restart the same file goes on, without asking again", async () => {
      app = await app.restart();
      await highlight(app, FIRST_EDITION, "When I was writing the first edition");
      await written(/^> When I was writing the first edition\b/m);
      assert(await folders.read(FOLDER, FILE)).toMatch(/^> Now comes the dilemma\b/m);
      assert(await folders.list(FOLDER)).toEqual([FILE]);
    });

    test("a folder that is gone is said to be, and is not made again", async () => {
      await folders.remove(FOLDER);
      const page = await openPage();
      await expect(page.getByText(/^The folder can’t be reached right now\./)).toBeVisible();
      assert(await folders.exists(FOLDER)).toBe(false);
      await page.getByRole("button", { name: `Take back ${FOLDER}` }).click();
      await expect(page.getByRole("button", { name: "Choose folder…" })).toBeVisible();
      await closeSettings(app);
    });
  });
}
