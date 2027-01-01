/** What a plugin draws itself, in its frame: what the app tells it, and what it takes from it. */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { registerPluginDrawingOwner } from "../lib/plugin-drawing";
import { normalizePluginView } from "../lib/plugin-view";
import type { PluginDrawing, PluginDrawingData } from "../lib/plugin-types";
import { decodePluginCallbacks } from "../runtime/plugin-callback-wire";
import { PluginDrawingBody } from "./PluginDrawingBody";

let dom: AppDom;
let activation: AbortController;
let heard: PluginDrawingData[];
let links: string[];
let runs: ({ background?: boolean } | undefined)[];
/** What the app told the page that is open. */
let told: { look?: { dark: boolean; locale: string; tokens: Record<string, string> }; data?: unknown }[];

beforeEach(async () => {
  dom = await installAppDom();
  activation = new AbortController();
  heard = [];
  links = [];
  runs = [];
  told = [];
});
afterEach(() => dom.cleanup());

function owned(openLink?: (url: string) => Promise<void>) {
  registerPluginDrawingOwner(activation.signal, {
    url: (page) => `about:blank#${page}`,
    allowed: true,
    openLink,
  });
}
/** A view as the plugin's worker hands it over. */
function view(fields: object = {}): PluginDrawing {
  const view = normalizePluginView(
    decodePluginCallbacks(
      {
        data: { kind: "blocks", blocks: [{ kind: "drawing", page: "pages/map.html", title: "Map", ...fields }] },
        callbacks: [],
      },
      () => null,
      undefined,
      activation.signal,
    ),
  );
  const shown = view.kind === "blocks" ? view.blocks[0] : undefined;
  if (shown?.kind !== "drawing") throw new Error("Expected a drawing");
  shown.onMessage = (message) => {
    heard.push(message);
  };
  return shown;
}
const show = (shown: PluginDrawing, patience?: number) =>
  dom.render(
    <PluginDrawingBody
      view={shown}
      patience={patience}
      onResult={async (run, options) => {
        runs.push(options);
        await run();
      }}
    />,
  );
const frame = () => dom.screen.getByTitle<HTMLIFrameElement>("Map");
/** The page in the frame says `fields`, or something else on the window does. */
const say = (fields: object, source: unknown = frame().contentWindow) =>
  act(async () => {
    const event = new dom.window.MessageEvent("message", { data: { readaware: 1, ...fields } });
    Object.defineProperty(event, "source", { value: source });
    dom.window.dispatchEvent(event);
  });
const listen = () => {
  const page = frame().contentWindow!;
  page.postMessage = ((message: (typeof told)[number]) => told.push(message)) as typeof page.postMessage;
};
const data = () => told.flatMap((message) => ("data" in message ? [message.data] : []));

test("the page stands closed off, and is given its data and the app’s look once it is there", async () => {
  owned();
  dom.document.documentElement.style.setProperty("--color-fg", "#111");
  await show(view({ data: { books: ["A"] } }));
  const element = frame();
  expect(element.getAttribute("sandbox")).toBe("allow-scripts");
  expect(element.getAttribute("src")).toBe("about:blank#pages/map.html");
  expect(dom.screen.getByRole("status")).toBeTruthy();
  listen();
  await say({ type: "ready" });
  expect(told[0]).toMatchObject({ data: { books: ["A"] }, look: { dark: false, locale: "en" } });
  expect(told[0]!.look!.tokens["--ra-fg"]).toBe("#111");
  expect(dom.screen.queryByRole("status")).toBeNull();
});

test("newer data and another theme reach the page that is open", async () => {
  owned();
  await show(view({ data: 1 }));
  const element = frame();
  listen();
  await say({ type: "ready" });
  await show(view({ data: 2 }));
  expect(frame()).toBe(element);
  expect(data().at(-1)).toBe(2);
  await act(async () => {
    dom.document.documentElement.dataset.theme = "dark";
  });
  await eventually(() => expect(told.at(-1)?.look?.dark).toBe(true));
});

test("only the page in the frame is heard, and its messages run without covering it", async () => {
  owned();
  await show(view());
  listen();
  await say({ type: "message", message: "from elsewhere" }, dom.window);
  await say({ type: "ready" }, dom.window);
  expect(dom.screen.getByRole("status")).toBeTruthy();
  await say({ type: "ready" });
  await say({ type: "message", message: { open: "A" } });
  await say({ type: "nonsense" });
  expect(heard).toEqual([{ open: "A" }]);
  expect(runs).toEqual([{ background: true }]);
});

test("the page is as tall as it says, within bounds, or as its view says", async () => {
  owned();
  await show(view());
  listen();
  await say({ type: "ready" });
  const box = () => frame().parentElement!.style.height;
  await say({ type: "size", height: 320.4 });
  expect(box()).toBe("321px");
  await say({ type: "size", height: 1_000_000 });
  expect(box()).toBe("1200px");
  await show(view({ height: 200 }));
  expect(box()).toBe("200px");
});

test("a key is the app’s too when the reader pressed it in the page, and not when a script says so", async () => {
  const keys: string[] = [];
  dom.document.addEventListener("keydown", (event) => keys.push(event.key));
  let touched = false;
  Object.defineProperty(dom.window.navigator, "userActivation", {
    configurable: true,
    get: () => ({ isActive: touched }),
  });
  const escape = { type: "key", key: { key: "Escape", code: "Escape" } };
  const search = { type: "key", key: { key: "k", code: "KeyK", metaKey: true } };
  owned();
  await show(view());
  await say(escape);
  await say(search);
  expect(keys).toEqual([]);

  // The focus is in the page, but the reader did nothing there.
  frame().focus();
  await say(search);
  expect(keys).toEqual([]);
  await say(escape);
  touched = true;
  await say(search);
  expect(keys).toEqual(["Escape", "k"]);
});

test("a link opens only for a plugin that may use the web", async () => {
  owned();
  await show(view());
  await say({ type: "link", url: "https://example.com/" });
  expect(links).toEqual([]);

  activation = new AbortController();
  owned(async (url) => {
    links.push(url);
  });
  await show(view());
  await say({ type: "link", url: "https://example.com/" });
  expect(links).toEqual(["https://example.com/"]);
});

test("a page that never says it is there gives way to a message, and can be tried again", async () => {
  owned();
  await show(view(), 20);
  const retry = await dom.screen.findByRole("button", { name: "Try again" });
  expect(dom.screen.getByText("This drawing couldn’t be shown.")).toBeTruthy();
  expect(dom.screen.queryByTitle("Map")).toBeNull();
  // Watched from before the press: on a busy machine the new try is over before the press returns.
  let shownAgain = false;
  const watch = new MutationObserver(() => (shownAgain ||= dom.screen.queryByTitle("Map") !== null));
  watch.observe(document.body, { childList: true, subtree: true });
  await dom.user.click(retry);
  watch.disconnect();
  expect(shownAgain).toBe(true);
});

test("a drawing with a control of its own is not shown, and trying again is not offered", async () => {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    owned();
    await show(view());
    await say({ type: "ready" });
    await say({ type: "control", name: "button" });
    expect(dom.screen.queryByTitle("Map")).toBeNull();
    expect(dom.screen.getByText("This drawing couldn’t be shown.")).toBeTruthy();
    expect(dom.screen.queryByRole("button", { name: "Try again" })).toBeNull();
    // Its author is told what to take out.
    expect(JSON.stringify(errors.mock.calls)).toContain("holds a <button>");
  } finally {
    errors.mockRestore();
  }
});

test("a view no running plugin stands behind shows no page", async () => {
  await show(view());
  expect(dom.screen.queryByTitle("Map")).toBeNull();
  expect(dom.screen.getByText("This drawing couldn’t be shown.")).toBeTruthy();
});
