import { expect, test } from "bun:test";
import { pluginViewSize } from "./plugin-view-layout";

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
