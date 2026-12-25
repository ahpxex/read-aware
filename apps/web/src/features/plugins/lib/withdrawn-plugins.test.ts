import { expect, test } from "bun:test";
import { isPluginWithdrawn, parseWithdrawnPlugins } from "./withdrawn-plugins";

test("a withdrawal covers every release, or those up to the last bad one", () => {
  const list = parseWithdrawnPlugins([{ id: "spy" }, { id: "broken", through: "1.2.0" }, { through: "1.0.0" }, "x"]);
  expect(list).toEqual([{ id: "spy" }, { id: "broken", through: "1.2.0" }]);
  expect(isPluginWithdrawn({ id: "spy", version: "9.0.0" }, list)).toBe(true);
  expect(isPluginWithdrawn({ id: "broken", version: "1.2.0" }, list)).toBe(true);
  expect(isPluginWithdrawn({ id: "broken", version: "1.2.1" }, list)).toBe(false);
  expect(isPluginWithdrawn({ id: "fine", version: "1.0.0" }, list)).toBe(false);
});

test("a registry without the list, or with something else there, withdraws nothing", () => {
  expect(parseWithdrawnPlugins(undefined)).toEqual([]);
  expect(parseWithdrawnPlugins({ id: "spy" })).toEqual([]);
});
