import { expect, test } from "bun:test";
import { declaredPluginViewSize, platedBlockRuns, pluginFormFieldLayout, pluginViewSize } from "./plugin-view-layout";

test("forms, editors and prose open compact", () => {
  expect(pluginViewSize({ kind: "form" })).toBe("compact");
  expect(pluginViewSize({ kind: "editor" })).toBe("compact");
  expect(pluginViewSize({ kind: "markdown" })).toBe("compact");
});

test("lists, details and composed views open at the standard width", () => {
  for (const kind of ["list", "detail", "blocks", "tree", "image"] as const) {
    expect(pluginViewSize({ kind })).toBe("standard");
  }
});

test("a table opens wide", () => {
  expect(pluginViewSize({ kind: "table" })).toBe("wide");
});

test("a view still on its way opens at the standard width", () => {
  expect(pluginViewSize(null)).toBe("standard");
});

test("short values sit in a settings row; free text takes the full width", () => {
  expect(pluginFormFieldLayout({ kind: "toggle" })).toBe("row");
  expect(pluginFormFieldLayout({ kind: "number" })).toBe("row");
  expect(pluginFormFieldLayout({ kind: "select" })).toBe("row");
  expect(pluginFormFieldLayout({ kind: "select", dynamicOptions: true })).toBe("stacked");
  expect(pluginFormFieldLayout({ kind: "time" })).toBe("row");
  for (const kind of ["text", "textarea", "secret", "choice", "checkbox"] as const) {
    expect(pluginFormFieldLayout({ kind })).toBe("stacked");
  }
});

test("a declared size wins over the kind; an invalid one falls back", () => {
  expect(pluginViewSize({ kind: "table", size: "compact" })).toBe("compact");
  expect(pluginViewSize({ kind: "form", size: "wide" })).toBe("wide");
  expect(pluginViewSize({ kind: "form", size: "huge" })).toBe("compact");
  expect(declaredPluginViewSize({ size: "wide" })).toBe("wide");
  expect(declaredPluginViewSize({ size: "huge" })).toBeUndefined();
  expect(declaredPluginViewSize({})).toBeUndefined();
  expect(declaredPluginViewSize(null)).toBeUndefined();
});

test("a settings page's blocks part into plates, each titled part a group of its own", () => {
  const text = (value: string) => ({ kind: "text" as const, text: value });
  const section = { kind: "section" as const, title: "Reminders", blocks: [text("inside")] };
  const notice = { kind: "group" as const, blocks: [text("why"), text("how")] };
  const alert = { kind: "alert" as const, title: "Offline", message: "Later", variant: "default" as const };

  expect(platedBlockRuns([text("a"), text("b"), section, { kind: "divider" }, notice, alert])).toEqual([
    { kind: "plate", blocks: [text("a"), text("b")] },
    { kind: "section", section },
    { kind: "plate", blocks: [notice] },
    { kind: "bare", block: alert },
  ]);
  // Parts a plugin wrapped in a nameless group are still parts.
  expect(platedBlockRuns([{ kind: "group", blocks: [section, section] }])).toEqual([
    { kind: "section", section },
    { kind: "section", section },
  ]);
});
