/**
 * The last bound on what one tool call puts in the conversation. Host tools
 * page their own listings well below it; it is there for the result nobody
 * sized (a plugin's tool, an unusual book), which could otherwise fill the
 * model's context by itself and fail every request after it.
 */
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";

export const MAX_TOOL_RESULT_CHARS = 60_000;

function limited(result: AgentToolResult<unknown>, max: number): AgentToolResult<unknown> {
  const total = result.content.reduce((sum, block) => sum + (block.type === "text" ? block.text.length : 0), 0);
  if (total <= max) return result;
  const content: AgentToolResult<unknown>["content"] = [];
  let left = max;
  for (const block of result.content) {
    if (block.type !== "text") {
      content.push(block);
      continue;
    }
    // Never half a surrogate pair at the cut.
    const text = block.text.slice(0, left).replace(/[\uD800-\uDBFF]$/, "");
    left -= Math.min(left, block.text.length);
    if (text) content.push({ ...block, text });
  }
  const notice = `[This result was cut: the first ${max} of ${total} characters are shown, so it may end inside a value. Ask for less (a filter, a page, one item) instead of repeating the call.]`;
  content.push({ type: "text", text: notice });
  return { ...result, content };
}

export function limitToolResults(tools: AgentTool[], max = MAX_TOOL_RESULT_CHARS): AgentTool[] {
  return tools.map((tool) => ({
    ...tool,
    execute: async (id, params, signal, onUpdate) => limited(await tool.execute(id, params, signal, onUpdate), max),
  }));
}
