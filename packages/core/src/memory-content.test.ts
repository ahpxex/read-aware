import { expect, test } from "bun:test";
import shared from "./memory-content-cases.json";
import { canonicalMemoryContent } from "./memory-query";

test("canonical memory text gives the shared cases results", () => {
  // The same cases pin canonical_memory_content in crates/store.
  for (const [input, canonical] of shared.cases) expect(canonicalMemoryContent(input!)).toBe(canonical!);
});
