import { describe, expect, test } from "bun:test";
import { instancesOf, verdictOf } from "./check-sync-models";

describe("the instances of a model", () => {
  test("say by their names what is expected of them", () => {
    const source =
      "module relay {\n}\nmodule holds { }\nmodule holdsDeep { }\nmodule withoutLease { }\nmodule withSharedNote { }";
    expect(instancesOf("a.qnt", source).map(({ name, expected }) => [name, expected])).toEqual([
      ["holds", "holds"],
      ["holdsDeep", "holds"],
      ["withoutLease", "violated"],
      ["withSharedNote", "violated"],
    ]);
  });

  test("a model that never shows its own failure is refused", () => {
    expect(() => instancesOf("a.qnt", "module relay { }\nmodule holds { }")).toThrow("no instance");
  });
});

describe("the verdict of a run", () => {
  test("a held and a violated invariant are told apart", () => {
    expect(verdictOf("20 distinct states found\n[ok] No violation found (471ms).")).toBe("holds");
    expect(verdictOf("Error: Invariant q_inv is violated.\n[violation] Found an issue (476ms).")).toBe("violated");
  });

  test("a checker that could not run is never the violation an instance expects", () => {
    for (const output of [
      "",
      "error: TLC error (see output above)",
      "[violation] Found an issue (3ms).\nerror: Failed to spawn TLC",
      "error: [QNT404] Name 'safe' not found",
    ]) {
      expect(verdictOf(output)).toBe("error");
    }
  });
});
