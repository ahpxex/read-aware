/**
 * The open-coding controls beside a trace: a binary verdict (or defer), the
 * note on the first failure, and an exclusion when the trace cannot be judged.
 * A failure asks for its note before moving on (the why is the open code).
 */
import { Button, Checkbox, Kbd, TextArea } from "@read-aware/ui";
import { forwardRef } from "react";
import {
  exclusionFor,
  type TraceAnnotation,
  type TraceExclusion,
  type TraceVerdict,
} from "../../../../src/evals/trace-annotations";
import type { SaveStatus } from "../../traces/annotation-store";
import type { OrderedTrace } from "../../traces/queue";
import { ANNOTATION_KEYS } from "../../traces/use-annotation-keys";

const VERDICTS: ReadonlyArray<{ value: TraceVerdict; label: string; key: string; active: string }> = [
  { value: "pass", label: "通过", key: "P", active: "border-[var(--ok)] bg-[var(--ok-bg)] text-[var(--ok)]" },
  { value: "fail", label: "不通过", key: "F", active: "border-[var(--fail)] bg-[var(--fail-bg)] text-[var(--fail)]" },
  { value: "defer", label: "待定", key: "D", active: "border-[var(--err)] bg-[var(--err-bg)] text-[var(--err)]" },
];

const EXCLUSION_TEXT: Record<TraceExclusion, { label: string; description: string }> = {
  "invalid-replay": {
    label: "这条重放不成立",
    description: "问题依赖重放时没有的东西：上一轮回答、联网搜索、读者档案或记忆。",
  },
  "invalid-scenario": { label: "这个测试场景不成立", description: "场景本身测不出它要测的东西，判断回答没有意义。" },
  "not-a-question": { label: "这不是有效的提问", description: "问候、误触、测试输入之类，不代表真实使用。" },
};

const STATUS_TEXT: Record<SaveStatus, string> = {
  saved: "已保存",
  pending: "未保存的修改…",
  saving: "保存中…",
  error: "保存失败",
};

export interface AnnotationPanelProps {
  trace: OrderedTrace;
  annotation: TraceAnnotation | undefined;
  saveStatus: SaveStatus | undefined;
  saveError: string | undefined;
  /** Set once the annotator tried to move on from a failure without a note. */
  noteMissing: boolean;
  onVerdict(verdict: TraceVerdict): void;
  onNote(note: string): void;
  onExclusion(exclusion: TraceExclusion | undefined): void;
  onRetry(): void;
}

export const AnnotationPanel = forwardRef<HTMLTextAreaElement, AnnotationPanelProps>(function AnnotationPanel(
  { trace, annotation, saveStatus, saveError, noteMissing, onVerdict, onNote, onExclusion, onRetry },
  noteRef,
) {
  const exclusion = exclusionFor(trace.source);
  const excluded = !!annotation?.exclusion;
  const verdict = annotation?.verdict;
  return (
    <section aria-label="标注" className="grid gap-5">
      <div>
        <div className="mb-2 flex items-baseline justify-between">
          <span className="text-[13px] font-medium text-[var(--muted)]">判断</span>
          {saveStatus && (
            <span
              role="status"
              className={`text-[11px] ${saveStatus === "error" ? "text-[var(--fail)]" : "text-[var(--subtle)]"}`}
            >
              {STATUS_TEXT[saveStatus]}
              {saveStatus === "error" && (
                <button
                  type="button"
                  className="ml-2 text-[var(--accent)] underline"
                  onClick={onRetry}
                  title={saveError}
                >
                  重试
                </button>
              )}
            </span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="判断">
          {VERDICTS.map((option) => {
            const active = verdict === option.value;
            return (
              <Button
                key={option.value}
                variant="outline"
                size="sm"
                aria-pressed={active}
                disabled={excluded}
                onClick={() => onVerdict(option.value)}
                className={`justify-between px-3 ${active ? option.active : ""}`}
              >
                {option.label}
                <Kbd className="bg-transparent">{option.key}</Kbd>
              </Button>
            );
          })}
        </div>
      </div>

      <TextArea
        ref={noteRef}
        label={verdict === "fail" ? "第一个出问题的地方" : "备注"}
        variant="outlined"
        size="sm"
        rows={5}
        value={annotation?.note ?? ""}
        placeholder={
          verdict === "fail"
            ? "站在读者的角度：哪里第一个不对？比如「没读选区就解释，把人物关系说反了」"
            : "看到什么值得记下的，随手写；不通过时必须写"
        }
        error={
          noteMissing && verdict === "fail" && !annotation?.note.trim()
            ? "不通过需要写下原因，才算标完这一条"
            : undefined
        }
        onChange={(event) => onNote(event.target.value)}
      />

      <Checkbox
        label={EXCLUSION_TEXT[exclusion].label}
        description={EXCLUSION_TEXT[exclusion].description}
        checked={annotation?.exclusion === exclusion}
        onChange={(event) => onExclusion(event.target.checked ? exclusion : undefined)}
      />

      <details className="text-xs text-[var(--muted)]">
        <summary className="cursor-pointer text-[var(--subtle)]">快捷键</summary>
        <dl className="mt-2 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5">
          {ANNOTATION_KEYS.map((entry) => (
            <div key={entry.label} className="contents">
              <dt className="flex gap-1">
                {entry.keys.map((key) => (
                  <Kbd key={key}>{key}</Kbd>
                ))}
              </dt>
              <dd className="m-0">{entry.label}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
});
