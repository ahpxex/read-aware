/**
 * A page content's own panel: where it stands on this book's pages, and what
 * its plugin lets the reader set about it.
 */
import { useState } from "react";
import { useAtomValue } from "jotai";
import { Caption, ChoiceGroup, InlineError } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { contributionText } from "@/i18n/plugin-text";
import {
  type HeaderActionInput,
  type PluginPagePlacement,
  PluginViewRenderer,
  type RegisteredHeaderAction,
  usePluginViewSource,
} from "@/features/plugins";
import { usePageContentChoice } from "../hooks/usePageContentChoice";
import { sideOf } from "../lib/page-content-choice";
import { pageContentStatusAtom } from "../state/page-content";

type PageContentPanelProps = {
  /** The content's button in the reader's header. */
  action: RegisteredHeaderAction;
  book: NonNullable<HeaderActionInput["book"]>;
  onClose: () => void;
};

const OFF = "off";

export function PageContentPanel({ action, book, onClose }: PageContentPanelProps) {
  const { t } = useTranslation(["reader", "plugins", "common"]);
  const { contents, placements, choose } = usePageContentChoice(book.id);
  const { layout, failures, nothingHere } = useAtomValue(pageContentStatusAtom);
  const content = contents.find(({ key }) => key === action.pageContent);
  const [optionsFailure, setOptionsFailure] = useState<{ error: unknown } | null>(null);
  const { view, refresh } = usePluginViewSource(
    action.view,
    content?.options !== undefined,
    () => action.view({ book }),
    (error) => setOptionsFailure({ error }),
    book.id,
  );
  if (!content) return null;
  const placement = placements.get(content.key) ?? null;
  const failure = placement ? failures.get(content.key) : undefined;
  const failed = failure
    ? { ...describeError(failure.error, { fallback: t("pageContent.failed") }), retry: failure.retry }
    : optionsFailure && {
        ...describeError(optionsFailure.error, { fallback: t("plugins:runtime.actionFailed") }),
        retry: () => {
          setOptionsFailure(null);
          refresh();
        },
      };
  const noRoom = sideOf(placement) !== null && layout !== null && layout.side === null && layout.verticalSide === null;
  return (
    <div className="flex flex-col gap-4">
      <ChoiceGroup<PluginPagePlacement | typeof OFF>
        layout="list"
        label={contributionText(content.title)}
        value={placement ?? OFF}
        options={[
          { value: OFF, label: t("pageContent.off") },
          ...content.placements.map((value) => ({ value, label: t(`pageContent.${value}`) })),
        ]}
        onChange={(value) => choose(content.key, value === OFF ? null : value)}
      />
      {noRoom && <Caption>{t("pageContent.noRoom")}</Caption>}
      {placement && nothingHere.has(content.key) && <Caption>{t("pageContent.nothingHere")}</Caption>}
      {failed && (
        <InlineError
          compact
          onRetry={failed.retryable ? failed.retry : undefined}
          retryLabel={t("common:errorBoundary.retry")}
        >
          {failed.body}
        </InlineError>
      )}
      {content.options && !optionsFailure && (
        <PluginViewRenderer view={view} onClose={onClose} className="max-h-[min(28rem,60vh)]" />
      )}
    </div>
  );
}
