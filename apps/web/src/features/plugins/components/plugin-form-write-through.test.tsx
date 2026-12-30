import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { viewportMedia } from "@read-aware/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { initI18n } from "@/i18n";
import type { PluginDetailView, PluginFormValues, PluginView } from "../lib/plugin-types";
import { PluginViewRenderer } from "./PluginViewRenderer";

/**
 * A write-through form debounces its edits. Whatever leaves its page next (an
 * action of the same page, Back, closing) must not outrun them: the edit is
 * written first, while the page it belongs to is still the one shown.
 */

type Log = string[];

function page(log: Log): PluginDetailView {
  return {
    kind: "detail",
    title: "Reminder",
    content: [
      {
        kind: "form",
        submitMode: "change",
        fields: [{ kind: "text", id: "title", label: "Title" }],
        onSubmit: (values: PluginFormValues) => {
          log.push(`saved ${String(values.title)}`);
        },
      },
    ],
    actions: [
      {
        id: "edit",
        label: "Edit",
        run: () => {
          log.push("edit");
          return { view: { kind: "markdown", title: "Editor", markdown: "Editing" } satisfies PluginView };
        },
      },
    ],
  };
}

async function mount() {
  await initI18n("en");
  const dom = new JSDOM("<!doctype html><div id='root'></div>");
  dom.window.matchMedia = viewportMedia(1024);
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const root = createRoot(dom.window.document.getElementById("root")!);
  const doc = dom.window.document;
  const button = (name: string) =>
    [...doc.querySelectorAll<HTMLElement>("button, [role=button]")].find(
      (candidate) => candidate.getAttribute("aria-label") === name || candidate.textContent?.trim().startsWith(name),
    )!;
  return {
    render: (view: PluginView) =>
      act(async () => {
        root.render(<PluginViewRenderer view={view} scroll="flow" />);
      }),
    async type(value: string) {
      const input = doc.querySelector("input") as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
      await act(async () => {
        input.focus();
        setter.call(input, value);
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
    },
    click: (name: string) =>
      act(async () => {
        button(name).click();
      }),
    text: () => doc.body.textContent ?? "",
    /** Past the write-through's debounce. */
    wait: () => act(() => new Promise((resolve) => setTimeout(resolve, 400))),
    async unmount() {
      await act(async () => root.unmount());
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

test("an action of the page writes the form's pending edit first", async () => {
  const log: Log = [];
  const view = await mount();
  try {
    await view.render(page(log));
    await view.type("Read chapter 5");
    // Within the debounce: the action must not leave the edit behind.
    await view.click("Edit");
    expect(log).toEqual(["saved Read chapter 5", "edit"]);
    expect(view.text()).toContain("Editing");
    await view.wait();
    expect(log).toEqual(["saved Read chapter 5", "edit"]);
  } finally {
    await view.unmount();
  }
});

test("Back writes the pushed page's pending edit before returning", async () => {
  const log: Log = [];
  const root: PluginView = {
    kind: "detail",
    title: "Reminders",
    content: [{ kind: "text", text: "Your reminders" }],
    actions: [{ id: "open", label: "Open", run: () => ({ view: page(log) }) }],
  };
  const view = await mount();
  try {
    await view.render(root);
    await view.click("Open");
    await view.type("Read chapter 5");
    await view.click("Back");
    expect(log).toEqual(["saved Read chapter 5"]);
    expect(view.text()).toContain("Your reminders");
    await view.wait();
    expect(log).toEqual(["saved Read chapter 5"]);
  } finally {
    await view.unmount();
  }
});

test("closing the page writes its pending edit", async () => {
  const log: Log = [];
  const view = await mount();
  await view.render(page(log));
  await view.type("Read chapter 5");
  await view.unmount();
  expect(log).toEqual(["saved Read chapter 5"]);
});

test("an edit already written is not written again by the next action", async () => {
  const log: Log = [];
  const view = await mount();
  try {
    await view.render(page(log));
    await view.type("Read chapter 5");
    await view.wait();
    await view.click("Edit");
    expect(log).toEqual(["saved Read chapter 5", "edit"]);
  } finally {
    await view.unmount();
  }
});
