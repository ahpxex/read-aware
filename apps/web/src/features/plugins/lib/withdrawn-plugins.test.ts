import { afterEach, beforeEach, expect, test } from "bun:test";
import { isPluginWithdrawn, newestWithdrawnList, parseWithdrawnList, rememberWithdrawnList } from "./withdrawn-plugins";

// localKV falls back to localStorage outside Tauri; bun has none.
const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeEach(() => {
  const kept = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    },
  });
});
afterEach(() => {
  if (saved) Object.defineProperty(globalThis, "localStorage", saved);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

test("a withdrawal covers every release, or those up to the last bad one", () => {
  const list = parseWithdrawnList({
    revision: 3,
    plugins: [{ id: "spy" }, { id: "broken", through: "1.2.0" }, { through: "1.0.0" }, "x"],
  });
  expect(list).toEqual({ revision: 3, plugins: [{ id: "spy" }, { id: "broken", through: "1.2.0" }] });
  const withdrawn = (id: string, version: string) => isPluginWithdrawn({ id, version }, list);
  expect(withdrawn("spy", "9.0.0")).toBe(true);
  expect(withdrawn("broken", "1.2.0")).toBe(true);
  expect(withdrawn("broken", "1.2.1")).toBe(false);
  expect(withdrawn("fine", "1.0.0")).toBe(false);
});

test("a version that does not clearly come after the last bad one stays withdrawn", () => {
  const list = {
    revision: 1,
    plugins: [
      { id: "broken", through: "1.2.0" },
      { id: "typo", through: "latest" },
    ],
  };
  for (const version of ["1.2.0-beta.9", "1.2.0+build.5", "1.3", "1.2.0.1", "newest"])
    expect(isPluginWithdrawn({ id: "broken", version }, list), version).toBe(true);
  expect(isPluginWithdrawn({ id: "typo", version: "9.0.0" }, list)).toBe(true);
});

test("a mirror's older registry, or one without the list, lifts nothing", () => {
  rememberWithdrawnList({ revision: 5, plugins: [{ id: "spy" }] });
  expect(newestWithdrawnList({ revision: 4, plugins: [] })?.revision).toBe(5);
  for (const missing of [undefined, [], { plugins: [] }, { revision: "6", plugins: [] }])
    expect(newestWithdrawnList(parseWithdrawnList(missing))?.revision).toBe(5);
  expect(isPluginWithdrawn({ id: "spy", version: "1.0.0" })).toBe(true);

  const lifted = newestWithdrawnList({ revision: 6, plugins: [] });
  rememberWithdrawnList(lifted!);
  expect(isPluginWithdrawn({ id: "spy", version: "1.0.0" })).toBe(false);
});
