/**
 * What plugins say of the selected words at once, in one card beside them:
 * each action with a `glance` is asked without being pressed, and answers if
 * the reader has turned that on in the plugin. The card goes with the
 * selection. Until one answers, and where none has anything to say, there is
 * no card.
 */
import { useCallback, useEffect, useState, type MouseEvent, type RefObject } from "react";
import { InlineError, ScrollArea } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import {
  contributionText,
  PluginViewRenderer,
  selectionActionOver,
  usePluginViewSource,
  type RegisteredSelectionAction,
  type SelectionActionInput,
} from "@/features/plugins";
import { useGlancePlacement } from "../hooks/useGlancePlacement";
import type { SelectionOverlayRect } from "../lib/selection-text";

/** A selection still being drawn, or made only to be marked, asks for nothing. */
export const GLANCE_SETTLE_MS = 300;

export type SelectionGlanceSource = { actions: readonly RegisteredSelectionAction[]; input: SelectionActionInput };

type SelectionGlanceProps = SelectionGlanceSource & {
  barRef: RefObject<HTMLElement | null>;
  barTop: number;
  anchorRect: SelectionOverlayRect;
};

/** A press on the card must not end a selection in the same document. */
const keepSelection = (event: MouseEvent) => event.preventDefault();

/** An answer goes with the selection or with its plugin (`glancingActionsAtom`), not by itself. */
const stay = () => {};

/** Mount it anew for other words: one card is about one passage. */
export function SelectionGlance({ actions, input, barRef, barTop, anchorRect }: SelectionGlanceProps) {
  const [settled, setSettled] = useState(false);
  const [speaking, setSpeaking] = useState<ReadonlySet<string>>(new Set());
  const { overlayRef, placement } = useGlancePlacement(barRef, anchorRect, barTop);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), GLANCE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  const onSpeaking = useCallback((key: string, speaks: boolean) => {
    setSpeaking((before) => {
      if (before.has(key) === speaks) return before;
      const after = new Set(before);
      if (speaks) after.add(key);
      else after.delete(key);
      return after;
    });
  }, []);

  return (
    <div ref={overlayRef} className="pointer-events-none absolute inset-0">
      {placement && settled && (
        <div
          hidden={speaking.size === 0}
          onMouseDown={keepSelection}
          style={{ left: placement.left, width: placement.width, maxHeight: placement.maxHeight, ...placement.edge }}
          className="ra-motion-fade-in pointer-events-auto absolute flex flex-col overflow-hidden rounded-surface border border-border bg-[var(--ra-main-surface-color)] font-sans text-sm leading-relaxed text-fg-muted shadow-[0_4px_16px_-6px_rgba(28,25,23,0.25)]"
        >
          <ScrollArea className="min-h-0 overscroll-contain px-4 py-3">
            <div className="flex flex-col gap-4">
              {actions.map((action) => (
                <GlanceAnswer key={action.key} action={action} input={input} onSpeaking={onSpeaking} />
              ))}
            </div>
          </ScrollArea>
        </div>
      )}
    </div>
  );
}

/** What one plugin has to say; nothing while it has not answered. */
function GlanceAnswer({
  action,
  input,
  onSpeaking,
}: {
  action: RegisteredSelectionAction;
  input: SelectionActionInput;
  onSpeaking: (key: string, speaks: boolean) => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const [closed, setClosed] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const { title, glance } = selectionActionOver(action, input);
  const { view, refresh } = usePluginViewSource(
    action.glance,
    true,
    () => glance?.() ?? null,
    (error) => setFailure({ error }),
  );
  const reload = useCallback(() => {
    setFailure(null);
    refresh();
  }, [refresh]);

  const { key } = action;
  const speaks = !closed && Boolean(view || failure);
  useEffect(() => {
    onSpeaking(key, speaks);
    return () => onSpeaking(key, false);
  }, [key, speaks, onSpeaking]);
  if (!speaks) return null;

  const name = contributionText(title);
  const problem = failure && describeError(failure.error, { fallback: t("runtime.actionFailed") });
  return (
    <div role="region" aria-label={name}>
      {problem ? (
        <InlineError
          compact
          onRetry={problem.retryable ? reload : undefined}
          retryLabel={t("common:errorBoundary.retry")}
        >
          {problem.body}
        </InlineError>
      ) : (
        <PluginViewRenderer
          view={view}
          onClose={() => setClosed(true)}
          onRetired={stay}
          onRequestRefresh={reload}
          containerTitle={name}
          surface="panel"
          scroll="flow"
        />
      )}
    </div>
  );
}
