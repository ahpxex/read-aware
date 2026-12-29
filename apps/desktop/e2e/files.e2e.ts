/**
 * Files that pass through the system's open and save panels. An isolated
 * instance never shows a native panel: where the app would present one, the
 * test answers through Understudy's stand-ins (`app.standIns`), and the app
 * then reads or writes the files it was given, as it does for a user.
 */
import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { strToU8, zipSync } from "fflate";
import { launchReadAware, REPO_ROOT } from "./readaware";
import { writeSettingInBackground } from "./seams";
import {
  BOOKS,
  closeDetails,
  closeSettings,
  coverOf,
  installPluginFolder,
  openDetails,
  openSettings,
  STORED_COVER,
} from "./ui";

/** An image the reader can pick as a cover. */
const COVER_IMAGE = join(REPO_ROOT, "apps/desktop/app-icon.png");
/** A font file the reader can import (Literata, Latin subset). */
const FONT_FILE = join(REPO_ROOT, "apps/landing/public/fonts/literata-normal-latin.woff2");

describe("books in and out through the system's panels", () => {
  let app: LaunchedApp;
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-files-"));
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(async () => {
    await app?.close();
    rmSync(files, { recursive: true, force: true });
  });

  test("import the books chosen in the open panel", async () => {
    await app.standIns.queue("dialog.open", [BOOKS.berger.file]);
    await app.getByRole("button", { name: "Import", exact: true }).click();
    await expect(coverOf(app, BOOKS.berger.title)).toBeVisible();

    const { request } = await app.standIns.waitForRequest("dialog.open");
    assert(request).toMatchObject({ title: "Import books", directory: false, multiple: true });
    assert(request.filters?.[0]?.extensions).toEqual(assert.arrayContaining(["epub", "pdf", "mobi", "azw3"]));
  });

  test("cancelling the open panel imports nothing", async () => {
    await app.standIns.queue("dialog.open", null);
    await app.getByRole("button", { name: "Import", exact: true }).click();
    await app.standIns.waitForRequest("dialog.open");
    await expect(app.getByRole("button", { name: /^Info about / })).toHaveCount(2);
    await expect(app.getByRole("status")).toHaveCount(0);
  });

  test("import a folder, its subfolders included", async () => {
    const folder = join(files, "Russian novels");
    mkdirSync(join(folder, "Dostoevsky"), { recursive: true });
    copyFileSync(BOOKS.karamazov.file, join(folder, "Dostoevsky", "karamazov.epub"));
    await app.standIns.queue("dialog.open", [folder]);
    await app.getByRole("button", { name: "More", exact: true }).click();
    await app.getByRole("button", { name: "Import folder" }).click();

    await expect(app.getByRole("status").filter({ hasText: "Imported “Russian novels”" })).toBeVisible();
    await expect(coverOf(app, BOOKS.karamazov.title)).toBeVisible();
    const { request } = await app.standIns.waitForRequest("dialog.open");
    assert(request).toMatchObject({ title: "Choose a folder of books", directory: true, multiple: false });
  });

  test("a chosen image becomes the cover, until the automatic cover is back", async () => {
    const details = await openDetails(app, BOOKS.refactoring.title);
    const cover = details.locator("img[src]");
    await expect(cover).toHaveCount(0);

    await app.standIns.queue("dialog.open", [COVER_IMAGE]);
    await details.getByRole("button", { name: "Change cover" }).click();
    await app.getByRole("menuitem", { name: "Choose an image…" }).click();
    await expect(cover).toHaveAttribute("src", STORED_COVER);
    const { request } = await app.standIns.waitForRequest("dialog.open");
    assert(request).toMatchObject({ multiple: false, directory: false });
    assert(request.filters?.[0]?.extensions).toContain("png");

    await details.getByRole("button", { name: "Change cover" }).click();
    await app.getByRole("menuitem", { name: "Use the automatic cover" }).click();
    await expect(cover).toHaveCount(0);
    await closeDetails(app);
  });

  test("export a book's original file where the save panel says", async () => {
    const target = join(files, "exported.epub");
    await app.standIns.queue("dialog.save", target);
    await coverOf(app, BOOKS.refactoring.title).click({ button: "right" });
    await app.getByRole("menuitem", { name: "Export original file…" }).click();

    await expect(app.getByRole("status").filter({ hasText: "Export finished" })).toBeVisible();
    assert(readFileSync(target).equals(readFileSync(BOOKS.refactoring.file))).toBe(true);
    const { request } = await app.standIns.waitForRequest("dialog.save");
    assert(request).toEqual({
      defaultPath: "Refactoring_ Improving the Design of Existing Code - Martin Fowler.epub",
      filters: [{ name: "EPUB file", extensions: ["epub"] }],
    });
  });

  test("cancelling the save panel writes nothing", async () => {
    await app.standIns.queue("dialog.save", null);
    await coverOf(app, BOOKS.refactoring.title).click({ button: "right" });
    await app.getByRole("menuitem", { name: "Export original file…" }).click();
    await app.standIns.waitForRequest("dialog.save");
    await expect(app.getByRole("status").filter({ hasText: "Export finished" })).toHaveCount(0);
    assert(readdirSync(files).sort((a, b) => a.localeCompare(b))).toEqual(["exported.epub", "Russian novels"]);
  });

  test("export several books into a chosen folder", async () => {
    const folder = join(files, "export");
    mkdirSync(folder);
    await app.standIns.queue("dialog.open", [folder]);
    await app.getByRole("button", { name: "More", exact: true }).click();
    await app.getByRole("button", { name: "Select books" }).click();
    await app.getByRole("button", { name: "Select all" }).click();
    await app.getByRole("button", { name: "Export the selected books’ original files" }).click();

    await expect(app.getByRole("status").filter({ hasText: "Export finished" })).toBeVisible();
    const exported = readdirSync(folder);
    assert(exported).toHaveLength(3);
    const sizes = exported.map((name) => readFileSync(join(folder, name)).length).sort((a, b) => a - b);
    const originals = [BOOKS.refactoring.file, BOOKS.berger.file, BOOKS.karamazov.file]
      .map((file) => readFileSync(file).length)
      .sort((a, b) => a - b);
    assert(sizes).toEqual(originals);
    assert((await app.standIns.waitForRequest("dialog.open")).request).toMatchObject({ directory: true });
    await app.keyboard.press("Escape");
  });
});

describe("data saved and loaded through the system's panels", () => {
  let app: LaunchedApp;
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-data-files-"));
  beforeAll(async () => {
    app = await launchReadAware({
      library: [BOOKS.refactoring.file],
      // A zip that holds no plugin.
      errors: [/plugin install failed .*manifest\.json not found/],
    });
  });
  afterAll(async () => {
    await app?.close();
    rmSync(files, { recursive: true, force: true });
  });

  test("the diagnostics bundle is saved after its preview", async () => {
    const target = join(files, "diagnostics.json");
    await app.standIns.queue("dialog.save", target);
    const settings = await openSettings(app, "About");
    await settings.getByRole("button", { name: "Save…", exact: true }).click();
    const preview = app.getByRole("dialog", { name: "Save a report" });
    await preview.getByRole("button", { name: "Save…", exact: true }).click();

    await expect(app.getByRole("status").filter({ hasText: "Report saved." })).toBeVisible();
    const bundle = JSON.parse(readFileSync(target, "utf8")) as Record<string, unknown>;
    assert(Object.keys(bundle)).toEqual(assert.arrayContaining(["appVersion", "platform", "plugins", "logs"]));
    const { request } = await app.standIns.waitForRequest("dialog.save");
    assert(request.defaultPath).toMatch(/^readaware-diagnostics-\d{4}-\d{2}-\d{2}\.json$/);
    await closeSettings(app);
  });

  test("a captured context bundle is saved as its published version", async () => {
    const target = join(files, "profile.json");
    const settings = await openSettings(app, "Data & Sync");
    await settings.getByRole("button", { name: "Create", exact: true }).click();
    const save = settings.getByRole("list", { name: "Versions" }).getByRole("button", { name: "Save…" });
    await expect(save).toHaveCount(1);
    await app.standIns.queue("dialog.save", target);
    await save.click();

    // The notice names the artifact, as the save panel suggested it.
    await expect(
      app.getByRole("status").filter({ hasText: /Saved user_profile_context-[0-9a-f]{64}\.json\./ }),
    ).toBeVisible();
    const bundle = JSON.parse(readFileSync(target, "utf8")) as { version: string; content: unknown };
    assert(bundle.version).toMatch(/^cb1:[0-9a-f]{64}$/);
    const { request } = await app.standIns.waitForRequest("dialog.save");
    assert(request.defaultPath).toBe(`user_profile_context-${bundle.version.slice(4)}.json`);

    // What one book holds is saved the same way, for the only book here.
    await settings.getByRole("combobox", { name: "What to save" }).click();
    await app.getByRole("option", { name: "Book memory" }).click();
    await expect(settings.getByRole("combobox", { name: "About" })).toContainText(`Book: ${BOOKS.refactoring.title}`);
    await settings.getByRole("button", { name: "Create", exact: true }).click();
    await expect(app.getByRole("status").filter({ hasText: /Version \S+ created: / })).toBeVisible();
    await settings.getByRole("button", { name: "Create", exact: true }).click();
    await expect(app.getByRole("status").filter({ hasText: /Nothing has changed since version \S+\./ })).toBeVisible();
    await closeSettings(app);
  });

  test("a complete backup is encrypted with the password and saved where the save panel says", async () => {
    const target = join(files, "library.age");
    await app.standIns.queue("dialog.save", target);
    const settings = await openSettings(app, "Data & Sync");
    await settings.getByRole("button", { name: "Export", exact: true }).click();
    const exportDialog = app.getByRole("dialog", { name: "Export a backup" });
    await exportDialog.getByRole("textbox", { name: "Backup password" }).fill("correct horse battery");
    await exportDialog.getByRole("textbox", { name: "Confirm password" }).fill("correct horse battery");
    await exportDialog.getByRole("button", { name: "Choose where to save…" }).click();

    await expect(app.getByRole("status").filter({ hasText: "Complete encrypted backup saved." })).toBeVisible({
      timeout: 30_000,
    });
    const backup = readFileSync(target);
    // An age file encrypted with a passphrase (scrypt recipient), the book inside it.
    assert(backup.subarray(0, 32).toString("latin1")).toStartWith("age-encryption.org/v1\n-> scrypt ");
    assert(backup.length).toBeGreaterThan(readFileSync(BOOKS.refactoring.file).length);
    const { request } = await app.standIns.waitForRequest("dialog.save");
    assert(request).toEqual({ defaultPath: "readaware-backup.age", filters: [{ name: "AGE", extensions: ["age"] }] });
    await closeSettings(app);
  });

  test("an imported font file joins the reading fonts", async () => {
    await app.standIns.queue("dialog.open", [FONT_FILE]);
    const settings = await openSettings(app, "Reading");
    const font = settings.getByRole("button", { name: /^Font / });
    await font.click();
    await app.getByRole("button", { name: "Import font…" }).click();

    // Literata is also one of the app's own fonts; the imported file is listed apart.
    await font.click();
    await expect(
      app.getByRole("group", { name: "Imported fonts" }).getByRole("option", { name: /^Literata WOFF2 · 84 KB/ }),
    ).toBeVisible();
    const { request } = await app.standIns.waitForRequest("dialog.open");
    assert(request).toMatchObject({ title: "Choose font files", multiple: true });
    assert(request.filters?.[0]?.extensions).toEqual(["ttf", "otf", "ttc", "woff", "woff2"]);

    // Its row carries the way to take it out again.
    const imported = app.getByRole("group", { name: "Imported fonts" });
    await imported.getByRole("button", { name: "Remove font" }).click();
    const remove = app.getByRole("dialog", { name: "Remove this font?" });
    await expect(remove).toContainText("Literata will be removed from all your devices.");
    await remove.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(remove).toHaveCount(0);
    await font.click();
    await expect(app.getByRole("option", { name: "Literata", exact: true })).toBeVisible();
    await expect(imported).toHaveCount(0);

    // The list is searched, and chosen from by the keys alone.
    const search = app.getByRole("combobox", { name: "Search fonts" });
    await search.fill("no such font");
    await expect(app.getByText("No matching fonts")).toBeVisible();
    await search.fill("litera");
    await search.press("Enter");
    await expect(settings.getByRole("button", { name: "Font Literata", exact: true })).toBeVisible();
    await font.click();
    await app.keyboard.press("Escape");
    await closeSettings(app);
  });

  test("a plugin is installed from the folder chosen for it", async () => {
    const plugin = join(files, "from-disk");
    mkdirSync(plugin);
    writeFileSync(
      join(plugin, "manifest.json"),
      JSON.stringify({
        id: "e2e-from-disk",
        name: "From Disk",
        version: "1.0.0",
        schemaVersion: 1,
        minAppVersion: "0.6.0",
        description: "A plugin the e2e test writes to disk.",
        author: "ReadAware e2e",
        main: "main.js",
        permissions: [],
        requires: {},
      }),
    );
    writeFileSync(join(plugin, "main.js"), "export default { async activate() {} };\n");
    const settings = await installPluginFolder(app, plugin, "From Disk");
    await expect(settings.getByRole("switch", { name: "Enable From Disk", exact: true })).toBeChecked();
    assert((await app.standIns.waitForRequest("dialog.open")).request).toMatchObject({ directory: true });
    await closeSettings(app);
  });

  test("a plugin is installed from a zip, and a zip that holds none is refused", async () => {
    const manifest = {
      id: "e2e-from-zip",
      name: "From Zip",
      version: "1.0.0",
      schemaVersion: 1,
      minAppVersion: "0.6.0",
      description: "A plugin the e2e test zips.",
      author: "ReadAware e2e",
      main: "main.js",
      permissions: [],
      requires: {},
    };
    const zip = join(files, "from-zip.zip");
    const empty = join(files, "no-plugin.zip");
    writeFileSync(
      zip,
      zipSync({
        "manifest.json": strToU8(JSON.stringify(manifest)),
        "main.js": strToU8("export default { async activate() {} };\n"),
      }),
    );
    writeFileSync(empty, zipSync({ "readme.txt": strToU8("No plugin here.") }));

    const settings = await openSettings(app, "Plugins");
    const choose = async (path: string) => {
      await app.standIns.queue("dialog.open", [path]);
      await settings.getByRole("button", { name: "Install plugin" }).click();
      await app.getByRole("menuitem", { name: "From zip…" }).click();
    };
    await choose(empty);
    const refused = app.getByRole("status").filter({ hasText: "This file isn’t a valid plugin package." });
    await expect(refused).toBeVisible();
    await refused.getByRole("button", { name: "Dismiss" }).click();
    await expect(refused).toHaveCount(0);

    await choose(zip);
    const consent = app.getByRole("dialog", { name: "Install From Zip?" });
    await consent.getByRole("button", { name: "Install", exact: true }).click();
    await expect(settings.getByRole("switch", { name: "Enable From Zip", exact: true })).toBeChecked();
    await closeSettings(app);
  });
});

describe("a backup restored into another library", () => {
  let source: LaunchedApp | undefined, target: LaunchedApp | undefined;
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-restore-"));
  afterAll(async () => {
    await Promise.all([source?.close(), target?.close()]);
    rmSync(files, { recursive: true, force: true });
  });

  test("merges in, even when the app writes in the background while the reader reviews it", async () => {
    const backup = join(files, "library.age");
    const password = "correct horse battery";
    source = await launchReadAware({ library: [BOOKS.refactoring.file] });
    await source.standIns.queue("dialog.save", backup);
    const exporting = await openSettings(source, "Data & Sync");
    await exporting.getByRole("button", { name: "Export", exact: true }).click();
    const exportDialog = source.getByRole("dialog", { name: "Export a backup" });
    await exportDialog.getByRole("textbox", { name: "Backup password" }).fill(password);
    await exportDialog.getByRole("textbox", { name: "Confirm password" }).fill(password);
    await exportDialog.getByRole("button", { name: "Choose where to save…" }).click();
    await expect(source.getByRole("status").filter({ hasText: "Complete encrypted backup saved." })).toBeVisible({
      timeout: 30_000,
    });
    await source.close();
    source = undefined;

    target = await launchReadAware({ library: [BOOKS.karamazov.file] });
    await target.standIns.queue("dialog.open", [backup]);
    const restoring = await openSettings(target, "Data & Sync");
    await restoring.getByRole("button", { name: "Import", exact: true }).click();
    const dialog = target.getByRole("dialog", { name: "Restore a backup" });
    await dialog.getByRole("textbox", { name: "Backup password" }).fill(password);
    await dialog.getByRole("button", { name: "Choose backup file" }).click();
    const merge = dialog.getByRole("button", { name: "Merge into this library" });
    await expect(merge).toBeVisible({ timeout: 30_000 });

    // The app's own bookkeeping while the summary is open, written as the
    // plugin update check writes it a few seconds after launch. The restore
    // applies to the data it planned against, so the write waits the review
    // out instead of making the plan stale, and the reader is not told that a
    // change of theirs failed to save.
    const background = await writeSettingInBackground(target, "read-aware-e2e-background", "during review");
    assert(background).toBeNull();
    await expect(target.getByText("Change not saved")).toHaveCount(0);

    await merge.click();
    await expect(dialog.getByText(/^Merged \d+ history entr(?:y|ies), \d+ files?\b/)).toBeVisible({ timeout: 60_000 });
    // The button reloads the page from its click handler, so the page can be
    // replaced before the click's own script reports back. That is the click
    // doing its job; whether it did is what the shelf below shows.
    await dialog
      .getByRole("button", { name: "Reload restored library" })
      .click()
      .catch((error: { code?: string }) => {
        if (error.code !== "understudy/navigated") throw error;
      });
    await target.waitUntilReady();
    await expect(coverOf(target, BOOKS.refactoring.title)).toBeVisible({ timeout: 30_000 });
    await expect(coverOf(target, BOOKS.karamazov.title)).toBeVisible();
  });
});
