import { expect, test } from "bun:test";
import type { Id } from "@read-aware/core";
import { buildSystemPrompt } from "../context/system-prompt";
import { createInMemoryDeps } from "../testing/fixtures";
import type { ThreadScope } from "../thread-scope";
import { buildAgentTools } from "./registry";
import { createAgentTurnState } from "./turn-state";

/** Every description string in a schema, however deeply nested. */
function descriptions(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const item of value) descriptions(item, out);
  else if (value && typeof value === "object")
    for (const [key, child] of Object.entries(value)) {
      if (key === "description" && typeof child === "string") out.push(child);
      else descriptions(child, out);
    }
  return out;
}

/** Property names and literal values of a schema: words of an argument, never tools. */
function properties(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) for (const item of value) properties(item, out);
  else if (value && typeof value === "object")
    for (const [key, child] of Object.entries(value)) {
      if (key === "properties") for (const name of Object.keys(child as object)) out.add(name);
      if (key === "const" && typeof child === "string") out.add(child);
      if (key === "enum") for (const name of child as unknown[]) out.add(String(name));
      properties(child, out);
    }
}

test("model-facing text names only tools the model can call", () => {
  const { deps } = createInMemoryDeps({ books: [{ id: "b" as Id, title: "Book", status: "reading" }] });
  // Tools that exist only with their port; their names may be mentioned.
  deps.pluginServices = {} as never;
  const scopes: ThreadScope[] = [
    { kind: "book", bookId: "b" as Id },
    { kind: "global", threadId: "g" },
  ];
  const names = new Set<string>();
  const words = new Set<string>();
  const texts: string[] = [];
  for (const scope of scopes) {
    for (const tool of buildAgentTools(scope, deps, createAgentTurnState())) {
      names.add(tool.name);
      properties(tool.parameters, words);
      texts.push(tool.description, ...descriptions(tool.parameters));
    }
    texts.push(buildSystemPrompt(scope, { book: { id: "b" as Id, title: "Book", status: "reading" } }));
  }
  // Anything spelled like a tool is one: a family member, a retired tool or a slip sends the model nowhere.
  const mentioned = new Set(texts.flatMap((text) => text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []));
  expect([...mentioned].filter((word) => !names.has(word) && !words.has(word)).sort()).toEqual([
    // Parts of the turn's context, and a tool offered only while spoilers are protected.
    "chapter_index",
    "reading_cursor",
    "request_spoiler_access",
    "visible_text",
  ]);
});
