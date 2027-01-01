/** What a plugin draws itself: it is shown, fed and heard, reaches nothing but its plugin, and is no more than a picture. */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  closeDetails,
  closeSettings,
  goTo,
  installPluginFolder,
  leaveReader,
  openBook,
  openDetails,
  openPluginPage,
  openSettings,
  showReaderControls,
} from "./ui";

const SOURCE = join(import.meta.dir, "drawing-plugin");
const NAME = "Drawing Specimen";

describe("what a plugin draws itself", () => {
  let app: LaunchedApp;
  let folder: string;
  /** What reached a server on this computer: the page tries every way there is. */
  const reached: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      reached.push(new URL(request.url).pathname);
      return new Response("", { headers: { "access-control-allow-origin": "*" } });
    },
  });

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "readaware-drawing-"));
    await cp(SOURCE, folder, { recursive: true });
    await writeFile(join(folder, "pages", "target.js"), `window.TARGET = "http://127.0.0.1:${server.port}";\n`);
    app = await launchReadAware({
      library: [BOOKS.refactoring.file],
      // A plugin that does what it may not is told so.
      errors: [
        /a drawing requires the ui:drawings permission/,
        /A drawing cannot stand on a settings page/,
        /A plugin's drawing holds a <button>/,
      ],
    });
    await installPluginFolder(app, folder, NAME);
    await closeSettings(app);
  });
  afterAll(async () => {
    await app?.close();
    await server.stop(true);
    await rm(folder, { recursive: true, force: true });
  });

  async function open(action: string): Promise<void> {
    await app.getByRole("button", { name: "More", exact: true }).click();
    await app.getByRole("button", { name: action, exact: true }).click();
  }
  /** What the page told its plugin, which the plugin shows in the app's own text. */
  const said = (from: App, name: string) => from.getByText(new RegExp(`^${name}: `));
  const press = (name: string) => app.getByRole("button", { name, exact: true }).click();
  /** The drawing is as wide as its place and no wider, and has its height from what it holds. */
  const withinItsPlace = (from: App) =>
    expect(async () => {
      const box = (await from.getByTitle("Map", { exact: true }).boundingBox())!;
      assert(box.width).toBeGreaterThan(150);
      assert(box.height).toBeGreaterThan(box.width * 0.4 + 10);
      assert(box.height).toBeLessThan(box.width * 0.4 + 80);
    }).toPass();
  /** The plugin's third action and those after it are in a menu. */
  const pressFromMenu = async (name: string) => {
    await press("More actions");
    await app.getByRole("menuitem", { name, exact: true }).click();
  };

  test("it opens with its plugin’s data, as tall as what it holds", async () => {
    await open("Map of the shelf");
    await expect(said(app, "Page")).toHaveText(/^Page: \w+, 1 books, en$/);
    const frame = app.getByTitle("Map", { exact: true });
    await expect(frame).toBeVisible();
    await expect(said(app, "Look")).toHaveText(/ 14px$/);
    await expect(async () => {
      const box = (await frame.boundingBox())!;
      // A canvas of 5 to 2 and a line of text: more than the picture, and no screenful of nothing.
      assert(box.height).toBeGreaterThan(box.width * 0.4 + 10);
      assert(box.height).toBeLessThan(box.width * 0.4 + 80);
    }).toPass();
  });

  test("new data reaches the drawing that is open, and what it says reaches the plugin", async () => {
    const page = (await said(app, "Page").innerText()).replace(/^Page: (\w+),.*$/s, "$1");
    await press("Say it in the drawing");
    await expect(said(app, "Heard")).toHaveText(`Heard: 1 books, turn 1, page ${page}`);
    await press("Say it in the drawing");
    // The same page heard both: it was not opened again.
    await expect(said(app, "Heard")).toHaveText(`Heard: 1 books, turn 2, page ${page}`);
  });

  test("it reaches no network, nothing of the app and no other storage", async () => {
    const answers: Record<string, string | RegExp> = {
      Fetch: "refused",
      Image: "refused",
      Script: "refused",
      Commands: /^(?:refused|no answer)$/,
      "Commands with the key": /^(?:refused|no answer)$/,
      "Native messages": "undefined",
      "App document": /^(?:SecurityError|TypeError)$/,
      "App address": /^(?:SecurityError|asked)$/,
      Storage: "SecurityError",
      Popup: "null",
      "Peer connection": "undefined",
      "Inline script": "undefined",
      Eval: "EvalError",
    };
    await expect(said(app, "Policy")).toHaveText(/connect-src.*img-src.*script-src/);
    for (const [name, answer] of Object.entries(answers)) {
      const text = (await said(app, name).innerText()).slice(name.length + 2).trim();
      if (typeof answer === "string") assert({ [name]: text }).toEqual({ [name]: answer });
      else assert(text, name).toMatch(answer);
    }
    assert(reached).toEqual([]);
  });

  test("it follows the app’s theme while it is open", async () => {
    await expect(said(app, "Look")).toHaveText(/^Look: light rgb/);
    const choose = async (theme: "Dark" | "Light") => {
      const settings = await openSettings(app, "Appearance");
      await settings.getByRole("button", { name: theme, exact: true }).click();
      await closeSettings(app);
    };
    await choose("Dark");
    await expect(said(app, "Look")).toHaveText(/^Look: dark rgb/);
    await choose("Light");
    await expect(said(app, "Look")).toHaveText(/^Look: light rgb/);
  });

  test("what is chosen in it opens the plugin’s next view, and the way back leads to it", async () => {
    await press("Choose in the drawing");
    await expect(app.getByText(`All about ${BOOKS.refactoring.title}.`)).toBeVisible();
    await press("Back");
    await expect(app.getByTitle("Map", { exact: true })).toBeVisible();
    await expect(said(app, "Page")).toBeVisible();
  });

  test("sent to a website, it goes nowhere and the app stays", async () => {
    await pressFromMenu("Send the drawing away");
    await Bun.sleep(1000);
    await expect(app.getByRole("heading", { name: "Map of the shelf" })).toBeVisible();
    assert(reached).toEqual([]);
    await goTo(app, "Library");
  });

  test("a picture of the package opened in its place runs no script", async () => {
    await open("Map of the shelf");
    await expect(said(app, "Policy")).toBeVisible();
    await pressFromMenu("Send the drawing to a picture with a script");
    await Bun.sleep(1000);
    await expect(app.getByRole("heading", { name: "Map of the shelf" })).toBeVisible();
    await expect(said(app, "Picture")).toHaveCount(0);
    assert(reached).toEqual([]);
    await goTo(app, "Library");
  });

  test("Escape pressed in it closes the window it stands in", async () => {
    await open("Map in a window");
    const dialog = app.getByRole("dialog", { name: NAME });
    await expect(said(app, "Page")).toBeVisible();
    await pressFromMenu("Press Escape in the drawing");
    // Not while the reader is elsewhere: a page cannot close what stands over it.
    await Bun.sleep(500);
    await expect(dialog).toBeVisible();
    await dialog.getByTitle("Map", { exact: true }).focus();
    await expect(dialog).toHaveCount(0);
  });

  test("beside a book it stands in the plugin’s panel", async () => {
    await openBook(app, BOOKS.refactoring.title);
    await showReaderControls(app);
    await app.getByRole("button", { name: "More", exact: true }).click();
    await app.getByRole("button", { name: "Map beside the book", exact: true }).click();
    await expect(app.getByText(/^Drawn in the panel: \w+, 1 books, en$/)).toBeVisible();
    await withinItsPlace(app);
    await leaveReader(app);
  });

  test("among a book’s details it stands in the plugin’s block", async () => {
    await openDetails(app, BOOKS.refactoring.title);
    const block = app.getByRole("region", { name: "Map of the library" });
    await expect(block.getByText(/^Drawn in book details: \w+, 1 books, en$/)).toBeVisible();
    await withinItsPlace(app);
    await closeDetails(app);
  });

  test("on the plugin’s settings page there is none", async () => {
    const settings = await openPluginPage(app, NAME);
    await expect(settings.getByText("This plugin has nothing it can show here right now")).toBeVisible();
    await expect(app.getByTitle("Map", { exact: true })).toHaveCount(0);
    await closeSettings(app);
  });

  test("once it holds a button of its own it is taken away, and the app’s own stay", async () => {
    await open("Map of the shelf");
    await expect(said(app, "Policy")).toBeVisible();
    await pressFromMenu("Put a button in the drawing");
    await expect(app.getByText("This drawing couldn’t be shown.")).toBeVisible();
    await expect(app.getByTitle("Map", { exact: true })).toHaveCount(0);
    await expect(app.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await expect(app.getByRole("button", { name: "Say it in the drawing" })).toBeVisible();
    await goTo(app, "Library");
  });

  test("without the permission it is not shown", async () => {
    const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
    const other = await mkdtemp(join(tmpdir(), "readaware-drawing-"));
    try {
      await cp(folder, other, { recursive: true });
      await writeFile(
        join(other, "manifest.json"),
        JSON.stringify({ ...manifest, id: "drawing-refused", name: "Refused Drawing", permissions: ["library:read"] }),
      );
      const main = await readFile(join(folder, "main.js"), "utf8");
      await writeFile(join(other, "main.js"), main.replaceAll("Map of the shelf", "Refused map"));
      await installPluginFolder(app, other, "Refused Drawing");
      await closeSettings(app);
      await open("Refused map");
      await expect(app.getByText(/^Page: /)).toHaveCount(0);
      await expect(app.getByTitle("Map", { exact: true })).toHaveCount(0);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });
});
