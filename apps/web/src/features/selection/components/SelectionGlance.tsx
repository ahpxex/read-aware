/**
 * What a plugin says of the selected words at once, in a card beside them: the
 * action the reader chose for it (Settings → Customize → Selection menu), asked
 * without being pressed. It goes with the selection. Until the plugin answers,
 * and where it has nothing to say, there is no card.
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

export type SelectionGlanceSource = { action: RegisteredSelectionAction; input: SelectionActionInput };

type SelectionGlanceProps = SelectionGlanceSource & {
  barRef: RefObject<HTMLElement | null>;
  barTop: number;
  anchorRect: SelectionOverlayRect;
};

/** A press on the card must not end a selection in the same document. */
const keepSelection = (event: MouseEvent) => event.preventDefault();

/** The card goes with the selection or with its plugin (`selectionGlanceAtom`), not by itself. */
const stay = () => {};

/** Mount it anew for other words: one card is about one passage. */
export function SelectionGlance({ action, input, barRef, barTop, anchorRect }: SelectionGlanceProps) {
  const { t } = useTranslation(["plugins", "common"]);
  const [settled, setSettled] = useState(false);
  const [closed, setClosed] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const { overlayRef, placement } = useGlancePlacement(barRef, anchorRect, barTop);
  const { title, glance } = selectionActionOver(action, input);
  const { view, refresh } = usePluginViewSource(
    action.glance,
    settled,
    () => glance?.() ?? null,
    (error) => setFailure({ error }),
  );
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), GLANCE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  const reload = useCallback(() => {
    setFailure(null);
    refresh();
  }, [refresh]);

  const name = contributionText(title);
  const problem = failure && describeError(failure.error, { fallback: t("runtime.actionFailed") });
  return (
    <div ref={overlayRef} className="pointer-events-none absolute inset-0">
      {placement && !closed && (view || problem) && (
        <div
          role="region"
          aria-label={name}
          onMouseDown={keepSelection}
          style={{ left: placement.left, width: placement.width, maxHeight: placement.maxHeight, ...placement.edge }}
          className="ra-motion-fade-in pointer-events-auto absolute flex flex-col overflow-hidden rounded-surface border border-border bg-[var(--ra-main-surface-color)] font-sans text-sm leading-relaxed text-fg-muted shadow-[0_4px_16px_-6px_rgba(28,25,23,0.25)]"
        >
          <ScrollArea className="min-h-0 overscroll-contain px-4 py-3">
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
          </ScrollArea>
        </div>
      )}
    </div>
  );
}
