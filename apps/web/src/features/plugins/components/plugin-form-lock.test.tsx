import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { viewportMedia } from "@read-aware/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { initI18n } from "@/i18n";
import { PluginFormLockContext } from "../hooks/usePluginFormDraft";
import type { PluginFormValues, PluginFormView } from "../lib/plugin-types";
import { PluginFormViewBody } from "./PluginFormViewBody";
import { PluginViewRenderer } from "./PluginViewRenderer";

/** A settings form as the host builds one: written through on every edit. */
function settingsForm(saved: PluginFormValues[]): PluginFormView {
  return {
    kind: "form",
    submitMode: "change",
    fields: [{ kind: "text", id: "server", label: "Server URL" }],
    onSubmit: (values) => {
      saved.push(values);
    },
  };
}

async function mount(host: "body" | "renderer" = "body") {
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
  const render = (view: PluginFormView, locked: boolean) =>
    act(async () => {
      root.render(
        host === "renderer" ? (
          <PluginViewRenderer view={view} formsLocked={locked} scroll="flow" />
        ) : (
          <PluginFormLockContext.Provider value={locked}>
            <PluginFormViewBody view={view} busy={false} onResult={async (run) => (await run()) ?? undefined} />
          </PluginFormLockContext.Provider>
        ),
      );
    });
  return {
    dom,
    render,
    input: () => dom.window.document.querySelector("input") as HTMLInputElement,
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

async function type(view: Awaited<ReturnType<typeof mount>>, value: string) {
  const input = view.input();
  const setter = Object.getOwnPropertyDescriptor(view.dom.window.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    input.focus();
    setter.call(input, value);
    input.dispatchEvent(new view.dom.window.Event("input", { bubbles: true }));
  });
}

test("a settings form is read-only while its plugin's data is being updated, and keeps what was typed", async () => {
  const before: PluginFormValues[] = [];
  const view = await mount();
  try {
    await view.render(settingsForm(before), false);
    expect(view.input().matches(":disabled")).toBe(false);

    // Typed just before the update began: its write-through has not run yet.
    await type(view, "https://dav.example");
    await view.render(settingsForm(before), true);
    expect(view.input().matches(":disabled")).toBe(true);
    await view.wait();
    expect(before).toEqual([]);
    expect(view.input().value).toBe("https://dav.example");

    // The update ends; the host rebuilds the form, whose own save writes the
    // edit at once — not a debounce later, when Connect may already have read.
    const after: PluginFormValues[] = [];
    await view.render(settingsForm(after), false);
    expect(view.input().matches(":disabled")).toBe(false);
    expect(after).toEqual([{ server: "https://dav.example" }]);
    await view.wait();
    expect(before).toEqual([]);
    expect(after).toEqual([{ server: "https://dav.example" }]);
  } finally {
    await view.unmount();
  }
});

test("a form that is not locked writes through as before", async () => {
  const saved: PluginFormValues[] = [];
  const view = await mount();
  try {
    await view.render(settingsForm(saved), false);
    await type(view, "https://dav.example");
    await view.wait();
    expect(saved).toEqual([{ server: "https://dav.example" }]);
  } finally {
    await view.unmount();
  }
});

test("in a plugin view, the held edit is saved by the view built after the lock, never the one built during it", async () => {
  const opened: PluginFormValues[] = [];
  const during: PluginFormValues[] = [];
  const after: PluginFormValues[] = [];
  const view = await mount("renderer");
  try {
    await view.render(settingsForm(opened), false);
    await type(view, "https://dav.example");
    // The update begins: the host rebuilds the form under the new revision, locked.
    await view.render(settingsForm(during), true);
    expect(view.input().matches(":disabled")).toBe(true);
    expect(view.input().value).toBe("https://dav.example");
    await view.wait();
    // It ends: unlocked, with the form rebuilt again. The session pairs the
    // two, so the write goes through the newest form's save.
    await view.render(settingsForm(after), false);
    expect(after).toEqual([{ server: "https://dav.example" }]);
    expect(during).toEqual([]);
    expect(opened).toEqual([]);
  } finally {
    await view.unmount();
  }
});

test("a secret typed before the lock is stored when it lifts, by the form built after it", async () => {
  const stored: Array<[string, string, string]> = [];
  const secretForm = (name: string): PluginFormView => ({
    kind: "form",
    submitMode: "change",
    fields: [{ kind: "secret", id: "password", label: "Password" }],
    onSubmit: () => undefined,
    secrets: {
      has: () => false,
      set: (id, value) => {
        stored.push([name, id, value]);
      },
      remove: () => undefined,
    },
  });
  const view = await mount("renderer");
  try {
    await view.render(secretForm("opened"), false);
    await type(view, "hunter2");
    await view.render(secretForm("during"), true);
    expect(view.input().matches(":disabled")).toBe(true);
    await view.wait();
    expect(stored).toEqual([]);
    await view.render(secretForm("after"), false);
    await view.wait();
    expect(stored).toEqual([["after", "password", "hunter2"]]);
  } finally {
    await view.unmount();
  }
});
