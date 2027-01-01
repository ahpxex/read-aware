/**
 * A plugin's drawing from end to end below the native side: the plugin runs in
 * its real sandbox Worker, its views cross the real wire into the app's own
 * components, and the app's `drawing.js` runs in the drawing's page. Only the
 * frame's policy and layout are left to the real app.
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { openDrawing, type DrawingFrame } from "@tests/helpers/drawing-frame";
import { eventually } from "@tests/helpers/eventually";
import { PluginSettingsSectionPanel } from "@/features/settings/sections/PluginSettingsSectionPanel";
import type { InstalledPlugin, PluginManifest } from "../lib/plugin-types";
import { startPluginWorker, type SandboxedPlugin } from "../runtime/plugin-worker-host";
import { PluginPlace } from "./PluginPlace";

const manifest: PluginManifest = {
  id: "people",
  name: "People",
  version: "1.2.0",
  schemaVersion: 1,
  requires: { contributions: { blocks: "^1.0.0" } },
  permissions: ["ui:drawings"],
  blocks: [{ id: "people", title: "People of the book", places: ["agent:below"] }],
};
const PAGE = {
  body: `<svg></svg>`,
  script: `
    readaware.onChange(({ people }) => {
      document.querySelector("svg").innerHTML = people
        .map((name) => '<g role="button" tabindex="0" aria-label="' + name + '"></g>').join("");
    });
    document.querySelector("svg").addEventListener("click", (event) => {
      const name = event.target.getAttribute("aria-label");
      readaware.send(event.shiftKey ? { more: name } : { open: name });
    });`,
};

let app: AppDom;
let plugin: SandboxedPlugin | undefined;
let page: DrawingFrame | undefined;

async function start(own: PluginManifest = manifest): Promise<SandboxedPlugin> {
  plugin = await startPluginWorker(own, "1.0.0", [], {
    moduleUrl: new URL("../../../../tests/fixtures/plugin-workers/drawing-probe.ts", import.meta.url).href,
  });
  await act(async () => plugin!.promote());
  return plugin;
}
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(async () => {
  page?.close();
  await act(async () => plugin?.terminate());
  page = plugin = undefined;
  await app.cleanup();
});

const frame = () => app.screen.findByTitle<HTMLIFrameElement>("People");
const open = async (parts: Partial<typeof PAGE> = {}) => {
  const element = await frame();
  await act(async () => {
    page = await openDrawing(app, element, { ...PAGE, ...parts });
  });
  return element;
};
const drawn = () =>
  Array.from(page!.document.querySelectorAll("[role=button]"), (node) => node.getAttribute("aria-label"));
const choose = (name: string, init: MouseEventInit = {}) =>
  act(async () => {
    const { MouseEvent } = page!.document.defaultView!;
    page!.document
      .querySelector(`[aria-label="${name}"]`)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });

test("what the plugin knows is drawn, what is chosen in the drawing reaches the plugin, and both stay in step", async () => {
  await start();
  await app.render(<PluginPlace place="agent:below" />);
  const element = await open();
  // The package's own file, with the version, so that an update is not shown from a cache.
  expect(element.getAttribute("src")).toMatch(/people\/pages\/people\.html\?v=1\.2\.0$/);
  expect(app.screen.queryByRole("status", { name: "Loading…" })).toBeNull();
  expect(drawn()).toEqual(["Dmitri"]);

  await choose("Dmitri");
  expect(await app.screen.findByText("Chosen in the drawing: Dmitri")).toBeTruthy();

  // The button beside it is the app's, and what it changes reaches the page that is open.
  await app.user.click(app.screen.getByRole("button", { name: "Meet Ivan" }));
  await eventually(() => expect(drawn()).toEqual(["Dmitri", "Ivan"]));
  expect(await frame()).toBe(element);
  await choose("Ivan");
  expect(await app.screen.findByText("Chosen in the drawing: Ivan")).toBeTruthy();
});

test("what the drawing asks for opens as a view of the app, with a way back to it", async () => {
  await start();
  await app.render(<PluginPlace place="agent:below" />);
  await open();
  await choose("Dmitri", { shiftKey: true });
  expect(await app.screen.findByText("All about Dmitri.")).toBeTruthy();
  expect(app.screen.queryByTitle("People")).toBeNull();
  await app.user.click(app.screen.getByRole("button", { name: "Back" }));
  expect(await frame()).toBeTruthy();
});

test("a field of the drawing's own keeps the keys of typing, and the app has the others", async () => {
  await start();
  await app.render(<PluginPlace place="agent:below" />);
  const element = await open();
  await act(async () => {
    page!.run(`document.body.insertAdjacentHTML("beforeend", '<input aria-label="Find"><button>Find</button>')`);
  });
  const { document: drawing } = page!;
  expect(app.screen.queryByText("This drawing couldn’t be shown.")).toBeNull();
  const heard: string[] = [];
  app.document.addEventListener("keydown", ({ key }) => heard.push(key));
  Object.defineProperty(app.document, "activeElement", { configurable: true, value: element });
  Object.defineProperty(app.window.navigator, "userActivation", { configurable: true, value: { isActive: true } });
  const press = (target: Element, key: string) =>
    act(async () => {
      const { KeyboardEvent } = drawing.defaultView!;
      target.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, metaKey: key !== "Escape", bubbles: true }));
    });
  const field = drawing.querySelector("input")!;
  for (const key of ["a", "c", "v", "z", "ArrowLeft", "Backspace", "k", "Escape"]) await press(field, key);
  await press(drawing.querySelector("button")!, "a");
  expect(heard).toEqual(["k", "Escape", "a"]);
});

test("the plugin's settings page shows no drawing", async () => {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    await start();
    const installed: InstalledPlugin = { manifest, enabled: true, builtin: false, installSource: "marketplace" };
    await app.render(<PluginSettingsSectionPanel plugin={installed} />);
    expect(await app.screen.findByText("This plugin has nothing it can show here right now")).toBeTruthy();
    expect(app.screen.queryByTitle("People")).toBeNull();
    expect(errors.mock.calls.flat().map(String).join(" ")).toContain("cannot stand on a settings page");
  } finally {
    errors.mockRestore();
  }
});

test("without the permission there is no drawing either", async () => {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    await start({ ...manifest, permissions: [] });
    await app.render(<PluginPlace place="agent:below" />);
    await eventually(() =>
      expect(errors.mock.calls.flat().map(String).join(" ")).toContain("a drawing requires the ui:drawings permission"),
    );
    expect(app.screen.queryByTitle("People")).toBeNull();
  } finally {
    errors.mockRestore();
  }
});
