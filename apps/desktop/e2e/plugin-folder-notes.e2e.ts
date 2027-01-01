/**
 * Notes in a Folder keeps one Markdown file per book in a folder the reader
 * hands over through the system's dialog (Understudy's stand-in): on disk the
 * file follows the marks, also after a restart, and what the reader wrote in
 * it or did to the folder is respected.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  BY_NOW,
  closeSettings,
  DILEMMA,
  FIRST_EDITION,
  highlight,
  installRepoPlugin,
  openPluginPage,
} from "./ui";

const NAME = "Notes in a Folder";
const FILE = "Refactoring_ Improving the Design of Existing Code.md";
const SECOND = "Refactoring_ Improving the Design of Existing Code 2.md";

describe("the Notes in a Folder plugin", () => {
  let app: LaunchedApp;
  // The page shows where a folder is: its real path, not one through a link.
  const files = realpathSync(mkdtempSync(join(tmpdir(), "readaware-e2e-notes-")));
  const vault = join(files, "Vault");
  const file = join(vault, FILE);
  const read = (path = file) => readFileSync(path, "utf8");
  /** The file on disk comes to hold `text`. */
  const written = (text: string | RegExp, path = file) =>
    expect(async () => assert(existsSync(path) ? read(path) : "no file").toMatch(text)).toPass({ timeout: 30_000 });
  const chooseFolder = async (button: string, folder = vault) => {
    const page = await openPluginPage(app, NAME);
    await app.standIns.queue("dialog.open", [folder]);
    await page.getByRole("button", { name: button }).click();
    const { request } = await app.standIns.waitForRequest("dialog.open");
    assert(request).toMatchObject({ directory: true, multiple: false });
    return page;
  };

  beforeAll(async () => {
    mkdirSync(join(vault, ".obsidian"), { recursive: true });
    writeFileSync(join(vault, "Shopping.md"), "- milk\n");
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
    await installRepoPlugin(app, "folder-notes", NAME);
  });
  afterAll(async () => {
    await app?.close();
    rmSync(files, { recursive: true, force: true });
  });

  test("a folder the reader chooses gets a file for the book with notes", async () => {
    let page = await chooseFolder("Choose folder…");
    await expect(page.getByText(/^No notes yet\./)).toBeVisible();
    assert(readdirSync(vault).sort()).toEqual([".obsidian", "Shopping.md"]);
    await closeSettings(app);
    await highlight(app, DILEMMA, "Now comes the dilemma");
    await written(/^> Now comes the dilemma\b/m);
    assert(read()).toMatch(/^# Refactoring: Improving the Design of Existing Code$/m);
    assert(read()).toMatch(/^## .*Bad Smells in Code$/m);
    assert(readdirSync(vault).sort()).toEqual([".obsidian", FILE, "Shopping.md"]);

    page = await openPluginPage(app, NAME);
    await expect(page.getByText("Last updated")).toBeVisible();
    await expect(page.getByText("Books", { exact: true })).toBeVisible();
    // The host names the folder, and offers it back.
    await expect(page.getByRole("button", { name: "Take back Vault" })).toBeVisible();
    await expect(page.getByText(vault)).toBeVisible();
    await closeSettings(app);
  });

  test("the file follows the marks and keeps what the reader wrote around them", async () => {
    writeFileSync(file, `---\ntags: [reading]\n---\n\n${read()}\n## My own thoughts\n\nBeck was right.\n`);
    await highlight(app, FIRST_EDITION, "When I was writing the first edition", "Look this up");
    await written(/^Look this up$/m);
    assert(read()).toMatch(
      /^---\ntags: \[reading\]\n---\n[^]*Now comes the dilemma[^]*\n## My own thoughts\n\nBeck was right\.\n$/,
    );
  });

  test("after a restart it goes on without asking for the folder again", async () => {
    app = await app.restart();
    await highlight(app, BY_NOW, "By now you have a good idea");
    await written(/^> By now you have a good idea\b/m);
    assert(read()).toContain("Beck was right.");
  });

  test("a file the reader edited inside is left alone, and the newest notes go to a new one when they say so", async () => {
    writeFileSync(file, read().replace("Look this up", "Looked it up: 1999"));
    const theirs = read();
    await highlight(app, BY_NOW, "how refactoring works");
    const page = await openPluginPage(app, NAME);
    await expect(page.getByRole("heading", { name: "Files you changed" })).toBeVisible({ timeout: 30_000 });
    assert(read()).toBe(theirs);
    await page.getByRole("button", { name: "Write the newest notes to new files" }).click();
    await written(/^> how refactoring works\b/m, join(vault, SECOND));
    await expect(page.getByRole("heading", { name: "Files you changed" })).toHaveCount(0);
    assert(read()).toBe(theirs);
    await closeSettings(app);
  });

  test("a folder that is away is waited for, and one taken back is not written again", async () => {
    renameSync(vault, join(files, "Elsewhere"));
    let page = await openPluginPage(app, NAME);
    await expect(page.getByText(/^The folder can’t be reached right now\./)).toBeVisible();
    await expect(page.getByText(/^Can’t be found\./)).toBeVisible();
    assert(existsSync(vault)).toBe(false);
    await closeSettings(app);
    page = await chooseFolder("Change folder…", join(files, "Elsewhere"));
    await expect(page.getByText(/^The folder can’t be reached right now\./)).toHaveCount(0);

    await page.getByRole("button", { name: "Take back Elsewhere" }).click();
    await expect(page.getByRole("button", { name: "Choose folder…" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Take back Elsewhere" })).toHaveCount(0);
    await closeSettings(app);
    const before = read(join(files, "Elsewhere", SECOND));
    await highlight(app, DILEMMA, "It is easy to explain how to delete an instance variable");
    // Longer than an update waits for the marks to settle.
    await Bun.sleep(5_000);
    assert(read(join(files, "Elsewhere", SECOND))).toBe(before);
  });
});
