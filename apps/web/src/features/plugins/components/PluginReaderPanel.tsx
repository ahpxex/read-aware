/**
 * A plugin's panel beside the open book (a reader header action registered with
 * `presentation: "panel"`): in the chat's place, or on a phone's sheet. Its
 * place, band, pin and width are the reader's own; this is what stands in it.
 */
import { useState } from "react";
import { InlineError } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { describeError, useTranslation } from "@/i18n";
import { contributionText } from "@/i18n/plugin-text";
import { usePluginViewSource } from "../hooks/usePluginViewSource";
import type { HeaderActionInput, RegisteredHeaderAction } from "../lib/plugin-types";
import { PluginViewRenderer } from "./PluginViewRenderer";

type PluginReaderPanelProps = {
  /** Null while the plugin is still starting. */
  action: RegisteredHeaderAction | null;
  book: NonNullable<HeaderActionInput["book"]>;
  /** On screen now. Out of sight the view keeps its place and hears of no changes. */
  shown: boolean;
  /** On a phone's sheet. */
  sheet?: boolean;
  onClose: () => void;
};

/** The panel goes with its plugin's action (`useReaderPluginPanel`), and stays open in the book's layout. */
const keepPlace = () => {};

export function PluginReaderPanel({ action, book, shown, sheet = false, onClose }: PluginReaderPanelProps) {
  const { t } = useTranslation(["plugins", "common"]);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const { view, refresh } = usePluginViewSource(
    action?.view,
    action !== null,
    () => action!.view({ book }),
    (error) => setFailure({ error }),
    book.id,
  );
  const reload = () => {
    setFailure(null);
    refresh();
  };
  const inset = "flex min-h-0 flex-1 flex-col px-[var(--ra-surface-inset)] pt-1 font-sans text-sm text-fg-muted";
  const insetWidth = sheet ? "[--ra-surface-inset:1.25rem]" : "[--ra-surface-inset:1rem]";
  if (failure) {
    const { body, retryable } = describeError(failure.error, { fallback: t("runtime.actionFailed") });
    return (
      <div className={cn(inset, insetWidth)}>
        <InlineError onRetry={retryable ? reload : undefined} retryLabel={t("common:errorBoundary.retry")}>
          {body}
        </InlineError>
      </div>
    );
  }
  return (
    <div className={cn(inset, insetWidth)}>
      <PluginViewRenderer
        view={view}
        onClose={onClose}
        onRetired={keepPlace}
        onRequestRefresh={reload}
        containerTitle={action ? contributionText(action.title) : undefined}
        viewStateKey={action?.key}
        paused={!shown}
        surface="panel"
        sheet={sheet}
        className="min-h-0 flex-1"
      />
    </div>
  );
}
