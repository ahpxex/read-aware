import { useState } from "react";
import { Markdown, ToolCall } from "./trace-parts";

interface TranscriptTurn {
  question: string;
  answer: string;
  selection?: string;
  cursor?: {
    chapterIndex?: number;
    chapterTitle?: string;
    bookProgress?: number;
  };
  tools?: Array<{ name: string; args?: unknown; output?: string; isError?: boolean }>;
}

function ToolTrace({ tools }: { tools: NonNullable<TranscriptTurn["tools"]> }) {
  const [open, setOpen] = useState(false);
  if (tools.length === 0) return null;
  return (
    <details className="mt-3" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-[11px] text-[var(--subtle)]">工具轨迹 · {tools.length}</summary>
      {open && (
        <div className="mt-2 grid gap-1">
          {tools.map((tool, index) => (
            <ToolCall key={`${tool.name}-${index}`} tool={tool} />
          ))}
        </div>
      )}
    </details>
  );
}

export function TranscriptView({ turns, activeIndex }: { turns: TranscriptTurn[]; activeIndex?: number }) {
  return (
    <div>
      {turns.map((turn, index) => (
        <section
          className={`border-t border-[var(--border)] py-3 first:border-t-0 ${
            activeIndex === index ? "border-l-[3px] border-l-[var(--accent)] pl-3.5" : ""
          }`}
          aria-current={activeIndex === index ? "true" : undefined}
          key={index}
        >
          <div className="mb-1.5 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.05em] text-[var(--muted)]">
            <span>读者</span>
            <span className="font-normal text-[var(--subtle)]">第 {index + 1} 轮</span>
            {turn.cursor?.chapterTitle && (
              <span className="ml-auto max-w-[60%] truncate font-normal normal-case tracking-normal text-[var(--subtle)] max-sm:max-w-[48%]">
                {turn.cursor.chapterTitle}
                {turn.cursor.bookProgress !== undefined ? ` · ${Math.round(turn.cursor.bookProgress * 100)}%` : ""}
              </span>
            )}
          </div>
          <div className="whitespace-pre-wrap border-l-[3px] border-[var(--accent)] py-1.5 pl-3.5 text-[15px] font-medium">
            {turn.question}
          </div>
          {turn.selection && (
            <blockquote className="mt-2 ml-4 border-l-2 border-[var(--border)] pl-3 text-xs text-[var(--muted)]">
              {turn.selection}
            </blockquote>
          )}
          <div className="mt-4 mb-1.5 text-[10px] font-semibold uppercase tracking-[0.05em] text-[var(--muted)]">
            Agent
          </div>
          <Markdown value={turn.answer} />
          <ToolTrace tools={turn.tools ?? []} />
        </section>
      ))}
    </div>
  );
}
