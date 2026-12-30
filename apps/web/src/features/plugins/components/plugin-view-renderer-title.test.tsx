import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { viewportMedia } from "@read-aware/ui/testing";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { initI18n } from "@/i18n";
import type { PluginView } from "../lib/plugin-types";
import { PluginViewRenderer } from "./PluginViewRenderer";

/** Mounts into a fresh JSDOM with the globals React and the renderer need. */
async function withDom(run: (dom: JSDOM, root: Root) => Promise<void>) {
  const dom = new JSDOM("<!doctype html><div id='root'></div>");
  dom.window.matchMedia = viewportMedia(1024);
  /** No layout in jsdom: observers never fire. */
  class InertObserver {
    observe() {}
    disconnect() {}
    unobserve() {}
  }
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0),
    cancelAnimationFrame: clearTimeout,
    ResizeObserver: InertObserver,
    IntersectionObserver: InertObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    await initI18n("en");
    await run(dom, root);
  } finally {
    await act(async () => {
      root.unmount();
    });
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("a root title that repeats the container title is not rendered twice, pushed views keep theirs", async () => {
  await withDom(async (dom, root) => {
    const detail: PluginView = { kind: "detail", title: "Jumper", content: [{ kind: "text", text: "Pushed body" }] };
    const view: PluginView = {
      kind: "detail",
      title: "Jumper",
      content: [{ kind: "text", text: "Root body" }],
      actions: [{ id: "details", label: "Details", run: () => ({ view: detail }) }],
    };
    const headings = () => [...dom.window.document.querySelectorAll("h2")].map((node) => node.textContent);
    await act(async () => {
      root.render(
        <StrictMode>
          <PluginViewRenderer view={view} containerTitle="Jumper" />
        </StrictMode>,
      );
    });
    expect(headings()).toEqual([]);
    expect(dom.window.document.body.textContent).toContain("Root body");
    await act(async () => {
      root.render(
        <StrictMode>
          <PluginViewRenderer view={view} containerTitle="Bookmarks" />
        </StrictMode>,
      );
    });
    expect(headings()).toEqual(["Jumper"]);
    await act(async () => {
      root.render(
        <StrictMode>
          <PluginViewRenderer view={view} containerTitle="Jumper" />
        </StrictMode>,
      );
    });
    await act(async () => {
      [...dom.window.document.querySelectorAll("button")].find((button) => button.textContent === "Details")!.click();
    });
    expect(headings()).toEqual(["Jumper"]);
    expect(dom.window.document.querySelector('button[aria-label="Back"]')).not.toBeNull();
    expect(dom.window.document.body.textContent).toContain("Pushed body");
  });
});

test("a list's toolbar shares the heading's line, once, and moves to a pushed view's own title row", async () => {
  await withDom(async (dom, root) => {
    const pushed: PluginView = {
      kind: "list",
      title: "Archive",
      items: [{ id: "b", title: "Older" }],
      actions: [{ id: "purge", label: "Purge", run: () => undefined }],
    };
    const view: PluginView = {
      kind: "list",
      items: [{ id: "a", title: "Entry" }],
      actions: [{ id: "archive", label: "Archive", run: () => ({ view: pushed }) }],
    };
    const buttons = (label: string) =>
      [...dom.window.document.querySelectorAll("button")].filter((button) => button.textContent === label);
    await act(async () => {
      root.render(
        <StrictMode>
          <PluginViewRenderer view={view} heading={<h2>Notes</h2>} />
        </StrictMode>,
      );
    });
    expect(buttons("Archive")).toHaveLength(1);
    const headingLine = dom.window.document.querySelector("h2")!.parentElement!.parentElement!;
    expect(headingLine.contains(buttons("Archive")[0])).toBe(true);
    await act(async () => {
      buttons("Archive")[0].click();
    });
    expect(buttons("Purge")).toHaveLength(1);
    expect(headingLine.contains(buttons("Purge")[0])).toBe(false);
    // The pushed view's own row stands in for the page's heading, with the way back in it.
    const titleRow = [...dom.window.document.querySelectorAll("h2")]
      .find((node) => node.textContent === "Archive")!
      .closest("div:has(button)")!.parentElement!;
    expect(titleRow.contains(buttons("Purge")[0])).toBe(true);
  });
});
