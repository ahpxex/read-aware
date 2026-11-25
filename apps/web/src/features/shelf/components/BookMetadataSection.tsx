import type { Ref } from "react";
import type { BookMetadataRecord } from "@read-aware/core";
import { Caption, InlineError, ItemList, RatingInput, Tag, TagInput } from "@read-aware/ui";
import { useTranslation, type ErrorDescription } from "../../../i18n";

export type BookMetadataSectionProps = {
  record: BookMetadataRecord | null;
  loadFailure: ErrorDescription | null;
  onRetry: () => void;
  /** Omitted: rating and tags are shown, not edited. */
  onRate?: (rating: number | null) => void;
  onTagsChange?: (tags: string[]) => void;
  tagSuggestions: string[];
  /**
   * The row that opens the information page; omitted when there is nothing
   * to show there and nothing to look the book up with.
   */
  information?: {
    /** A glimpse of the page (publisher · published · language), or null. */
    summary: string | null;
    onOpen: () => void;
    /** Focus returns here from the information page. */
    rowRef?: Ref<HTMLButtonElement>;
  };
};

/**
 * What the reader adds to a book on its details page — their rating and tags
 * — and the row that opens everything its sources describe (publisher,
 * identifiers, subjects, description…) on a page of its own, so the details
 * stay short however much a provider found.
 */
export function BookMetadataSection({
  record,
  loadFailure,
  onRetry,
  onRate,
  onTagsChange,
  tagSuggestions,
  information,
}: BookMetadataSectionProps) {
  const { t } = useTranslation(["shelf", "common"]);

  if (loadFailure && !record) {
    return (
      <InlineError
        compact
        onRetry={loadFailure.retryable ? onRetry : undefined}
        retryLabel={t("common:errorBoundary.retry")}
      >
        {t("metadata.loadFailed")}
      </InlineError>
    );
  }
  if (!record) return null;

  return (
    <div className="space-y-4 border-t border-border pt-4">
      <div className="flex items-center justify-between gap-4">
        <Caption className="text-fg-subtle">{t("metadata.yourRating")}</Caption>
        <RatingInput label={t("metadata.yourRating")} value={record.rating} onChange={onRate} />
      </div>
      {onTagsChange ? (
        <TagInput
          label={t("metadata.tags")}
          values={record.tags}
          onChange={onTagsChange}
          suggestions={tagSuggestions}
          placeholder={t("metadata.addTag")}
        />
      ) : record.tags.length ? (
        <div className="flex flex-wrap gap-1.5" aria-label={t("metadata.tags")}>
          {record.tags.map((tag) => (
            <Tag key={tag}>{tag}</Tag>
          ))}
        </div>
      ) : null}
      {information && (
        // The row's own inset (for its hover fill) pulled back out, so its
        // text keeps the section's left edge.
        <ItemList className="-mx-2">
          <ItemList.Item
            ref={information.rowRef}
            title={t("metadata.information")}
            subtitle={information.summary ?? undefined}
            onClick={information.onOpen}
          />
        </ItemList>
      )}
    </div>
  );
}
