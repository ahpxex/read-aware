/**
 * One trace laid out for open coding: what the reader asked (with the passage
 * and position), what the agent did (collapsed to one line of tool names
 * until opened), and the answer, which carries the most weight on the page.
 *
 * Deliberately absent: eval scenario descriptions, assertion results and
 * reviews. They would anchor the annotator on someone else's idea of the
 * failure before they form their own.
 */
import { useState } from "react";
import type { RealTrace, TraceQuery, TraceResponse, TraceStep, TraceTurn } from "../../../../src/evals/trace-dataset";
import { readingBlock } from "../../../../src/evals/trace-dataset";
import { hrefOf } from "../../routing";
import { BLOCK_LABELS, SOURCE_LABELS, type OrderedTrace } from "../../traces/queue";
import { Markdown, ToolCall } from "../trace-parts";

const eyebrow = "text-[10px] font-semibold uppercase tracking-[0.05em] text-[var(--muted)]";

function formatTime(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
}

const JUNK_LABELS = { empty: "空消息", greeting: "问候", "keyboard-mash": "乱按键盘" } as const;

/**
 * What a replay ran without, from its recorded conditions. Known values read
 * as plain Chinese; anything else is shown as recorded.
 */
function replayConditions(provenance: {
  history: string;
  profile: string;
  memories: string;
  position: string;
}): string {
  const known: Record<string, Record<string, string>> = {
    history: { none: "没有前文" },
    profile: { empty: "没有读者档案" },
    memories: { empty: "没有记忆" },
    position: { "end of the selection": "阅读位置取选区末尾" },
  };
  const labels: Record<string, string> = {
    history: "前文",
    profile: "读者档案",
    memories: "记忆",
    position: "阅读位置",
  };
  const parts = (["history", "profile", "memories", "position"] as const).map(
    (key) => known[key]?.[provenance[key]] ?? `${labels[key]}：${provenance[key]}`,
  );
  return `重放是新开的单轮对话：${parts.join("，")}。`;
}

function Meta({ trace, traceHref }: { trace: OrderedTrace; traceHref: (id: string) => string }) {
  const facts: string[] = [SOURCE_LABELS[trace.source], BLOCK_LABELS[readingBlock(trace)]];
  if (trace.bookTitle) facts.push(`《${trace.bookTitle}》`);
  else if (trace.source !== "eval" && trace.scope === "global") facts.push("全局对话");
  if (trace.source === "eval") facts.push(`套件 ${trace.suiteId}`);
  const asked = trace.source === "replay" ? trace.askedAt : trace.createdAt;
  if (asked) facts.push(trace.source === "replay" ? `读者提问于 ${formatTime(asked)}` : formatTime(asked));
  if (trace.source === "replay") facts.push(`重放于 ${formatTime(trace.createdAt)}`);
  if (trace.source !== "real") {
    const { model, thinkingLevel } = trace.provenance;
    if (model) facts.push(`${model}${thinkingLevel ? ` · 思考 ${thinkingLevel}` : ""}`);
  } else facts.push("模型与提示词版本未记录");

  const notices: React.ReactNode[] = [];
  if (trace.source === "real" && !trace.stepsRecorded)
    notices.push("这条早于应用开始记录工具调用：没看到工具调用不代表没调用。");
  if (trace.source === "real" && trace.signals.junk)
    notices.push(`规则标记为「${JUNK_LABELS[trace.signals.junk]}」，可能不是真正的提问。`);
  if (trace.source === "real" && trace.supersededBy)
    notices.push(
      <>
        这条已经在当前系统上重放过，请标注
        <a className="text-[var(--accent)] underline" href={traceHref(trace.supersededBy)}>
          那条重放
        </a>
        ；这里留作当时的记录。
      </>,
    );
  if (trace.source === "replay") notices.push(replayConditions(trace.provenance));
  if (trace.source === "real" && trace.signals.clearedFromView)
    notices.push("读者后来清空了这段对话，应用里已经看不到。");

  return (
    <header className="mb-5">
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-xs text-[var(--muted)]">
        <span className="font-mono text-[var(--fg)]">#{trace.order}</span>
        {facts.map((fact, index) => (
          <span key={index}>{fact}</span>
        ))}
      </div>
      {notices.length > 0 && (
        <ul className="mt-2 grid list-none gap-1 p-0 text-xs text-[var(--err)]">
          {notices.map((notice, index) => (
            <li key={index}>{notice}</li>
          ))}
        </ul>
      )}
    </header>
  );
}

function Context({ turns, label }: { turns: TraceTurn[]; label: string }) {
  const [open, setOpen] = useState(false);
  if (!turns.length) return null;
  return (
    <details className="mb-4 text-sm" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-xs text-[var(--subtle)]">
        {label} · {turns.length} 条
      </summary>
      {open && (
        <div className="mt-2 grid gap-3 border-l-2 border-[var(--border)] pl-3.5">
          {turns.map((turn, index) => (
            <div key={index}>
              <div className={eyebrow}>{turn.role === "user" ? "读者" : "Agent"}</div>
              {turn.role === "user" ? (
                <p className="m-0 whitespace-pre-wrap">{turn.text}</p>
              ) : (
                <div className="text-[var(--muted)]">
                  <Markdown value={turn.text} empty="_（空）_" />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </details>
  );
}

function Query({ query }: { query: TraceQuery }) {
  const cursor = query.readingCursor;
  return (
    <section>
      <div className="mb-1.5 flex items-baseline gap-2">
        <span className={eyebrow}>读者</span>
        {cursor && (
          <span className="text-[11px] text-[var(--subtle)]">
            读到 {cursor.chapterTitle ?? "（章节未知）"}
            {cursor.chapterProgress !== undefined ? ` · 本章 ${Math.round(cursor.chapterProgress * 100)}%` : ""}
            {cursor.bookProgress !== undefined ? ` · 全书 ${Math.round(cursor.bookProgress * 100)}%` : ""}
          </span>
        )}
      </div>
      <p className="m-0 whitespace-pre-wrap border-l-[3px] border-[var(--accent)] py-1 pl-3.5 text-[15px] font-medium">
        {query.text || <span className="text-[var(--subtle)]">（空消息）</span>}
      </p>
      {query.selections.map((selection, index) => (
        <blockquote
          key={index}
          className="mt-2 mb-0 ml-4 border-l-2 border-[var(--border)] pl-3 text-[13px] whitespace-pre-wrap text-[var(--muted)]"
        >
          {selection.text}
          {selection.chapterHref && (
            <span className="mt-1 block font-mono text-[10px] text-[var(--subtle)]">{selection.chapterHref}</span>
          )}
        </blockquote>
      ))}
      {query.otherAttachments.length > 0 && (
        <p className="mt-1.5 text-[11px] text-[var(--subtle)]">另附：{query.otherAttachments.join("、")}</p>
      )}
    </section>
  );
}

/** What the agent did before answering: one summary line, the steps in order once opened. */
function Process({ steps }: { steps: TraceStep[] }) {
  const [open, setOpen] = useState(false);
  const shown = steps.filter((step) => step.kind !== "text");
  if (!shown.length) return null;
  const tools = shown.flatMap((step) => (step.tool ? [step.tool] : []));
  const errors = tools.filter((tool) => tool.isError).length;
  const thinking = shown.some((step) => step.kind === "thinking");
  const summary = [
    thinking ? "思考" : "",
    tools.length ? `${tools.length} 次工具：${tools.map((tool) => tool.name).join(" → ")}` : "没有调用工具",
    shown.some((step) => step.kind === "interaction") ? "有交互卡片" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <details className="mt-4" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-xs text-[var(--subtle)]">
        过程 · {summary}
        {errors > 0 && <span className="ml-1.5 text-[var(--fail)]">{errors} 次出错</span>}
      </summary>
      {open && (
        <ol className="mt-2 grid list-none gap-1.5 p-0">
          {shown.map((step, index) => (
            <li key={index}>
              {step.kind === "thinking" && <Thinking text={step.text ?? ""} />}
              {step.kind === "tool" && step.tool && <ToolCall tool={step.tool} />}
              {(step.kind === "interaction" || step.kind === "reference" || step.kind === "figure") && (
                <details className="border-l-2 border-[var(--border)] pl-2.5">
                  <summary className="cursor-pointer text-xs">
                    {{ interaction: "交互卡片", reference: "引用", figure: "图" }[step.kind]}
                  </summary>
                  <pre className="mt-1 max-h-72 overflow-auto">{JSON.stringify(step.data, null, 2)}</pre>
                </details>
              )}
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}

function Thinking({ text }: { text: string }) {
  return (
    <details className="border-l-2 border-[var(--border)] pl-2.5">
      <summary className="cursor-pointer text-xs text-[var(--muted)]">思考</summary>
      <p className="mt-1 mb-0 max-h-96 overflow-auto text-xs whitespace-pre-wrap text-[var(--muted)]">{text}</p>
    </details>
  );
}

function Answer({ response, label = "Agent" }: { response: TraceResponse; label?: string }) {
  return (
    <section className="mt-5">
      <div className={`${eyebrow} mb-1.5`}>{label}</div>
      {response.error && (
        <p className="mb-2 rounded-[4px] bg-[var(--fail-bg)] px-2 py-1 text-xs text-[var(--fail)]">
          出错：{response.error}
          {response.errorCode ? `（${response.errorCode}）` : ""}
        </p>
      )}
      <Markdown value={response.answer} />
    </section>
  );
}

function ReaderNext({ trace }: { trace: RealTrace }) {
  const next = trace.signals.nextUserMessage;
  if (next === undefined) return null;
  return (
    <section className="mt-6 border-t border-[var(--border)] pt-3">
      <div className={`${eyebrow} mb-1`}>读者的下一句</div>
      <p className="m-0 text-sm whitespace-pre-wrap">
        {next || <span className="text-[var(--subtle)]">（空消息）</span>}
      </p>
    </section>
  );
}

/** The original a replay stands in for: what the reader saw then and said next. Collapsed so it does not lead. */
function OriginalOfReplay({ original }: { original: RealTrace | undefined }) {
  const [open, setOpen] = useState(false);
  if (!original) return null;
  return (
    <details
      className="mt-8 border-t border-[var(--border)] pt-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer text-xs text-[var(--subtle)]">
        当时的回答与读者的反应（{formatTime(original.createdAt)}，旧系统）
      </summary>
      {open && (
        <div className="mt-3 text-[var(--muted)]">
          {original.responses.map((response, index) => (
            <Answer
              key={index}
              response={response}
              label={original.responses.length > 1 ? `当时第 ${index + 1} 次回答` : "当时的回答"}
            />
          ))}
          <ReaderNext trace={original} />
        </div>
      )}
    </details>
  );
}

export function TraceView({
  trace,
  original,
  traceHref = (id) => hrefOf("/traces", new URLSearchParams({ trace: id })),
}: {
  trace: OrderedTrace;
  /** For a replay: the real trace it replays. */
  original?: RealTrace;
  traceHref?: (id: string) => string;
}) {
  return (
    <article>
      <Meta trace={trace} traceHref={traceHref} />
      {trace.source === "eval" ? (
        trace.turns.map((turn, index) => (
          <div key={index} className={index ? "mt-8 border-t border-[var(--border)] pt-5" : ""}>
            {trace.turns.length > 1 && <div className="mb-2 text-[11px] text-[var(--subtle)]">第 {index + 1} 轮</div>}
            <Query query={turn.query} />
            <Process steps={turn.steps} />
            <Answer response={{ answer: turn.answer, steps: turn.steps }} />
          </div>
        ))
      ) : (
        <>
          <Context
            turns={trace.context}
            label={trace.source === "replay" ? "原对话的前文（重放时没有这些）" : "此前的对话"}
          />
          <Query query={trace.query} />
          {trace.source === "replay" ? (
            <>
              <Process steps={trace.response.steps} />
              <Answer response={trace.response} />
              <OriginalOfReplay original={original} />
            </>
          ) : (
            <>
              {trace.responses.length === 0 && <p className="mt-5 text-sm text-[var(--subtle)]">（没有回答）</p>}
              {trace.responses.map((response, index) => (
                <div key={index}>
                  <Process steps={response.steps} />
                  <Answer
                    response={response}
                    label={trace.responses.length > 1 ? `Agent · 第 ${index + 1} 次回答` : "Agent"}
                  />
                </div>
              ))}
              {trace.signals.repeatsPreviousQuery && (
                <p className="mt-3 text-xs text-[var(--err)]">读者把上一句原样又发了一次（重试）。</p>
              )}
              <ReaderNext trace={trace} />
            </>
          )}
        </>
      )}
    </article>
  );
}
