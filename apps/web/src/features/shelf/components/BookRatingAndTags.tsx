import type { BookMetadataRecord } from "@read-aware/core";
import { RatingInput, TagInput } from "@read-aware/ui";
import { useTranslation } from "../../../i18n";

export type BookRatingAndTagsProps = {
  record: BookMetadataRecord;
  onRate: (rating: number | null) => void;
  onTagsChange: (tags: string[]) => void;
  tagSuggestions: string[];
};

/**
 * What the reader adds to a book — their stars and tags — set beside its
 * cover with its title and author, where they read as part of the book
 * rather than as a form. Both save as they change; neither waits for Edit.
 */
export function BookRatingAndTags({ record, onRate, onTagsChange, tagSuggestions }: BookRatingAndTagsProps) {
  const { t } = useTranslation("shelf");
  return (
    <div className="space-y-2">
      <RatingInput label={t("metadata.yourRating")} value={record.rating} onChange={onRate} size={16} />
      <TagInput
        variant="inline"
        label={t("metadata.tags")}
        values={record.tags}
        onChange={onTagsChange}
        suggestions={tagSuggestions}
        placeholder={t("metadata.addTag")}
      />
    </div>
  );
}
