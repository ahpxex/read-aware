import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ToolStepOutcome } from "../chunks";

/**
 * Extract the model-visible text from a tool result for the local execution
 * trace. Structured `details` stay private to their purpose-built UI (cards,
 * interaction prompts); image payloads are deliberately not copied into chat
 * persistence.
 */
export function toolResultText(result: AgentToolResult<unknown>): string | undefined {
  const text = result.content
    .filter((item): item is Extract<(typeof result.content)[number], { type: "text" }> => item.type === "text")
    .map((item) => item.text)
    .filter((item) => item.trim().length > 0)
    .join("\n");
  return text || undefined;
}

/**
 * pi turns a tool's thrown error into a text result before any event carries
 * it, so the error's stable code would be gone by `tool_execution_end`. These
 * wrappers keep what each call threw, by tool call id, for the end of that
 * call to classify. The tool still throws: the model sees the same error
 * result as before.
 */
export function recordToolFailures(tools: AgentTool[], thrown: Map<string, unknown>): AgentTool[] {
  return tools.map((tool) => ({
    ...tool,
    execute: async (id, params, signal, onUpdate) => {
      try {
        return await tool.execute(id, params, signal, onUpdate);
      } catch (error) {
        thrown.set(id, error);
        throw error;
      }
    },
  }));
}

/**
 * The reader-facing end of one call. A call that ended in error while its turn
 * was being stopped was cut short, whatever it threw on the way out (pi's
 * "Operation aborted", the tool's own AbortError); any other error result is
 * the tool's own failure.
 */
export function toolStepOutcome(isError: boolean, turnStopped: boolean): ToolStepOutcome {
  if (!isError) return "done";
  return turnStopped ? "interrupted" : "failed";
}
