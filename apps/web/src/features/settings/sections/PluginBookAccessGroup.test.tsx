import { afterEach, beforeEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { initI18n } from "@/i18n";
import type { InstalledPlugin, PluginBookAccess } from "@/features/plugins";
import { PluginBookAccessGroup } from "./PluginBookAccessGroup";

const books = [
  { id: "first", title: "First" },
  { id: "second", title: "Second" },
];

function installed(
  bookAccess: PluginBookAccess,
  source: InstalledPlugin["bookAccessSource"] = "user",
): InstalledPlugin {
  return {
    manifest: {
      id: "example",
      name: "Example",
      version: "1.0.0",
      schemaVersion: 1,
      requires: {},
      permissions: ["library:read"],
    },
    enabled: true,
    bookAccess,
    bookAccessSource: source,
  };
}

let dom: JSDOM;
let root: Root;
let saved: Map<string, PropertyDescriptor | undefined>;

beforeEach(async () => {
  dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost", pretendToBeVisual: true });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  await initI18n("en");
  root = createRoot(dom.window.document.getElementById("root")!);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  dom.window.close();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

const button = (text: string) =>
  [...dom.window.document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === text,
  )!;
/** There only while something waits to be saved. */
const saveButton = () => dom.window.document.querySelector<HTMLButtonElement>("button[aria-busy]");
const pressed = () =>
  [...dom.window.document.querySelectorAll<HTMLButtonElement>("button[aria-pressed='true']")].map(
    (candidate) => candidate.textContent,
  );

test("saves only a changed grant, and stays busy while the host restarts the plugin", async () => {
  const pending = Promise.withResolvers<void>();
  const updates: Array<[string, PluginBookAccess]> = [];
  const update = async (id: string, grant: PluginBookAccess) => {
    updates.push([id, grant]);
    await pending.promise;
  };
  const render = (plugin: InstalledPlugin) =>
    root.render(
      <StrictMode>
        <PluginBookAccessGroup plugin={plugin} books={books} update={update} />
      </StrictMode>,
    );

  await act(async () => render(installed({ mode: "all" })));
  expect(saveButton()).toBeNull();

  await act(async () => button("Current book").click());
  expect(saveButton()!.disabled).toBe(false);

  await act(async () => saveButton()!.click());
  expect(updates).toEqual([["example", { mode: "current" }]]);
  expect(saveButton()!.disabled).toBe(true);
  expect(saveButton()!.textContent).toBe("Saving…");

  // updatePluginBookAccess publishes the new grant before its restart has
  // settled. That prop change must not clear the in-flight busy state.
  await act(async () => render(installed({ mode: "current" })));
  expect(saveButton()!.disabled).toBe(true);
  expect(saveButton()!.textContent).toBe("Saving…");

  await act(async () => {
    pending.resolve();
    await pending.promise;
  });
  // Nothing is pending once the enforced grant matches the draft.
  expect(saveButton()).toBeNull();
  expect(pressed()).toEqual(["Current book"]);
});

test("keeps the draft and reports a failed save", async () => {
  const update = async () => {
    throw new Error("restart failed");
  };
  await act(async () =>
    root.render(<PluginBookAccessGroup plugin={installed({ mode: "all" })} books={books} update={update} />),
  );
  await act(async () => button("One specific book").click());
  await act(async () => saveButton()!.click());

  expect(dom.window.document.body.textContent).toContain("Couldn’t change which books this plugin can use");
  expect(pressed()).toEqual(["One specific book"]);
  expect(saveButton()!.disabled).toBe(false);
});

test("follows a grant changed elsewhere unless the user is editing", async () => {
  const update = async () => {};
  const render = (plugin: InstalledPlugin) =>
    root.render(<PluginBookAccessGroup plugin={plugin} books={books} update={update} />);

  await act(async () => render(installed({ mode: "all" })));
  await act(async () => render(installed({ mode: "current" })));
  expect(pressed()).toEqual(["Current book"]);
  expect(saveButton()).toBeNull();

  // An unsaved choice survives a change published by another surface.
  await act(async () => button("One specific book").click());
  await act(async () => render(installed({ mode: "all" })));
  expect(pressed()).toEqual(["One specific book"]);
  expect(saveButton()!.disabled).toBe(false);
});

test("discloses a legacy grant", async () => {
  await act(async () =>
    root.render(<PluginBookAccessGroup plugin={installed({ mode: "all" }, "legacy-domain")} books={books} />),
  );
  expect(dom.window.document.body.textContent).toContain("installed before you could choose its books");

  // A built-in plugin came with the app: there was no install that could have asked.
  await act(async () =>
    root.render(
      <PluginBookAccessGroup
        plugin={{ ...installed({ mode: "all" }, "legacy-domain"), builtin: true }}
        books={books}
      />,
    ),
  );
  expect(dom.window.document.body.textContent).not.toContain("installed before you could choose its books");
});
