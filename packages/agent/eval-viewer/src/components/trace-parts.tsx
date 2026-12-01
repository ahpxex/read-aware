/** Rendering pieces shared by the run transcripts and the trace annotating page. */
import DOMPurify from "dompurify";
import { marked } from "marked";
import { useState } from "react";

/** A model answer: sanitized markdown. */
export function Markdown({ value, empty = "_没有返回回答_" }: { value: string; empty?: string }) {
  return (
    <div
      className="markdown-body max-w-[920px] text-sm leading-7"
      dangerouslySetInnerHTML={{
        __html: DOMPurify.sanitize(marked.parse(value || empty, { async: false })),
      }}
    />
  );
}

export interface ToolCallView {
  name: string;
  args?: unknown;
  output?: string;
  isError?: boolean;
  outputTruncated?: boolean;
}

/** One tool call, collapsed to its name; arguments and output render only once opened. */
export function ToolCall({ tool }: { tool: ToolCallView }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className={`border-l-2 pl-2.5 ${tool.isError ? "border-[var(--fail)]" : "border-[var(--border)]"}`}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex cursor-pointer items-center gap-2 text-xs">
        <code>{tool.name}</code>
        {tool.isError && (
          <span className="rounded-[4px] bg-[var(--fail-bg)] px-1.5 text-[10px] text-[var(--fail)]">错误</span>
        )}
        {tool.args !== undefined && <span className="truncate text-[var(--subtle)]">{argsSummary(tool.args)}</span>}
      </summary>
      {open && (
        <>
          {tool.args !== undefined && (
            <pre className="mt-1 max-h-72 overflow-auto">{JSON.stringify(tool.args, null, 2)}</pre>
          )}
          {tool.output && <pre className="mt-1 max-h-96 overflow-auto">{tool.output}</pre>}
          {tool.outputTruncated && (
            <p className="mt-1 text-[11px] text-[var(--subtle)]">
              应用只存了输出的前 8000 字；模型当时看到的是完整输出。
            </p>
          )}
        </>
      )}
    </details>
  );
}

/** The arguments on one line, for the collapsed row: `{"around":"selection"}` reads as `around: selection`. */
function argsSummary(args: unknown): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return JSON.stringify(args);
  return Object.entries(args as Record<string, unknown>)
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(" · ")
    .slice(0, 160);
}
