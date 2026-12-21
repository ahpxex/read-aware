import { afterAll, beforeAll, describe, test } from "bun:test";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import { BOOKS, BUILT_IN_PLUGINS, closeSettings, openBook, openSettings, showReaderControls } from "./ui";

/**
 * What every built-in plugin shares. Each one's own flows are in
 * `plugin-<id>.e2e.ts`, which `scripts/check-plugin-e2e.ts` requires.
 */
describe("the built-in plugins", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(() => app?.close());

  test("are all installed and on", async () => {
    const settings = await openSettings(app, "Plugins");
    const installed = settings.getByRole("tabpanel", { name: "Installed" });
    // A desktop development build serves every plugin in the repository, so
    // the marketplace's WebDAV Sync is installed here too.
    for (const name of [...BUILT_IN_PLUGINS, "WebDAV Sync"]) {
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
});
