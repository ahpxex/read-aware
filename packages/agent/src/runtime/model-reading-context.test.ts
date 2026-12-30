import { expect, test } from "bun:test";
import { modelReadingPrompt, validateModelReadingContext } from "./model-reading-context";

test("the fragments travel as data beside the prompt, never inside it", () => {
  const prompt = modelReadingPrompt("Typed question", { selection: "SELECTION_947", surrounding: "PASSAGE_628" });
  expect(prompt.startsWith("Typed question\n\n")).toBe(true);
  expect(prompt).toEndWith(JSON.stringify({ selection: "SELECTION_947", surrounding: "PASSAGE_628" }));
  expect(modelReadingPrompt("Typed question", { selection: "SELECTION_947" })).not.toContain("surrounding");
});

test("Worker input is validated and copied, including required fragment declarations", () => {
  for (const value of [
    null,
    [],
    "text",
    { extra: "text" },
    { selection: 3 },
    { required: "selection" },
    { required: ["other"] },
    { required: ["selection"] },
    { selection: " ", required: ["selection"] },
  ]) {
    expect(() => validateModelReadingContext(value)).toThrow(
      expect.objectContaining({ code: "ai/invalid-reading-context" }),
    );
  }
  const input = { selection: "text", required: ["selection", "selection"] };
  const copied = validateModelReadingContext(input);
  input.selection = "changed";
  input.required.length = 0;
  expect(copied).toEqual({ selection: "text", surrounding: undefined, required: ["selection"] });
});
