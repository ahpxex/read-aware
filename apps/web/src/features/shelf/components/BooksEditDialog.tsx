import { useId, useMemo, useState } from "react";
import { ArrowCounterClockwise, DotsThree } from "@phosphor-icons/react";
import {
  Button,
  Caption,
  Checkbox,
  Dialog,
  DropdownMenu,
  IconButton,
  RatingInput,
  TagInput,
  TextField,
  iconButtonClassName,
} from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { LibraryBook } from "@/features/library";
import { useBooksEdit } from "../hooks/useBooksEdit";
import {
  BATCH_FIELDS,
  booksEditOf,
  emptyBatchDraft,
  isEmptyBooksEdit,
  selectionTags,
  sharedValue,
  type BatchDraft,
  type BatchField,
  type BatchFieldMode,
} from "../lib/books-edit";

type BooksEditDialogProps = {
  books: LibraryBook[];
  open: boolean;
  onClose: () => void;
  /** After the edit is saved. */
  onSaved: () => void;
};

const sectionLabel = "mb-1.5 font-sans text-[13px] font-medium text-fg-muted";

/**
 * Edit the selected books together: add and remove tags, rate them, and set,
 * empty or restore shared fields. Whatever is left alone keeps each book's
 * own value; saving is one change to every book.
 */
export function BooksEditDialog({ books, open, onClose, onSaved }: BooksEditDialogProps) {
  const { t } = useTranslation("shelf");
  const bookIds = useMemo(() => books.map((book) => book.id), [books]);
  const { tagSuggestions, saving, save } = useBooksEdit(bookIds, open);
  const [draft, setDraft] = useState<BatchDraft>(emptyBatchDraft);
  const formId = useId();
  const presentTags = useMemo(() => selectionTags(books), [books]);
  const edit = booksEditOf(draft);

  const close = () => {
    setDraft(emptyBatchDraft());
    onClose();
  };
  const setField = (field: BatchField, mode: BatchFieldMode) =>
    setDraft((current) => ({ ...current, fields: { ...current.fields, [field]: mode } }));

  const fieldLabel: Record<BatchField, string> = {
    authors: t("metadata.authors"),
    series: t("metadata.series"),
    publisher: t("metadata.publisher"),
    language: t("metadata.language"),
  };

  const fieldInput = (field: BatchField) => {
    const mode = draft.fields[field];
    const shared = sharedValue(books, field);
    const placeholder =
      mode.kind === "clear"
        ? t("batchEdit.willClear")
        : mode.kind === "reset"
          ? t("batchEdit.willReset")
          : (shared ?? t("batchEdit.keep"));
    // The shelf's author line follows a list of names, the user's or the
    // automatic one, so authors can be set and restored but not emptied here.
    const trailing =
      mode.kind === "clear" || mode.kind === "reset" ? (
        <IconButton
          label={t("batchEdit.undo")}
          size="sm"
          icon={<ArrowCounterClockwise size={14} />}
          onClick={() => setField(field, { kind: "keep" })}
        />
      ) : (
        <DropdownMenu
          align="right"
          triggerLabel={t("batchEdit.fieldActions", { field: fieldLabel[field] })}
          trigger={
            <span className={iconButtonClassName({ size: "sm" })}>
              <DotsThree size={16} weight="bold" aria-hidden="true" />
            </span>
          }
          items={[
            ...(field === "authors"
              ? []
              : [{ label: t("batchEdit.clear"), onClick: () => setField(field, { kind: "clear" }) }]),
            { label: t("batchEdit.reset"), onClick: () => setField(field, { kind: "reset" }) },
          ]}
        />
      );
    return (
      <TextField
        key={field}
        label={fieldLabel[field]}
        value={mode.kind === "set" ? mode.value : ""}
        placeholder={placeholder}
        disabled={mode.kind === "clear" || mode.kind === "reset"}
        helperText={field === "authors" ? t("metadata.authorsHint") : undefined}
        onChange={(event) =>
          setField(field, event.target.value ? { kind: "set", value: event.target.value } : { kind: "keep" })
        }
        trailingAction={trailing}
      />
    );
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t("batchEdit.title", { count: books.length })}
      className="max-w-md max-h-[min(85vh,100%)] overflow-y-auto [--ra-surface-inset:1.5rem]"
    >
      <form
        id={formId}
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (isEmptyBooksEdit(edit) || saving) return;
          void save(edit).then((saved) => {
            if (!saved) return;
            setDraft(emptyBatchDraft());
            onSaved();
          });
        }}
      >
        <section className="space-y-3">
          <TagInput
            label={t("batchEdit.addTags")}
            values={draft.addTags}
            suggestions={tagSuggestions}
            placeholder={t("metadata.addTag")}
            onChange={(addTags) => setDraft((current) => ({ ...current, addTags }))}
          />
          {presentTags.length > 0 && (
            <fieldset>
              <legend className={sectionLabel}>{t("batchEdit.removeTags")}</legend>
              <div className="grid max-h-32 grid-cols-2 gap-x-4 gap-y-2 overflow-y-auto">
                {presentTags.map((tag) => (
                  <Checkbox
                    key={tag.name}
                    label={t("batchEdit.tagCount", { name: tag.name, tagged: tag.count, total: books.length })}
                    checked={draft.removeTags.includes(tag.name)}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setDraft((current) => ({
                        ...current,
                        removeTags: checked
                          ? [...current.removeTags, tag.name]
                          : current.removeTags.filter((name) => name !== tag.name),
                      }));
                    }}
                  />
                ))}
              </div>
            </fieldset>
          )}
        </section>

        <section>
          <p className={sectionLabel}>{t("metadata.rating")}</p>
          <div className="flex items-center gap-3">
            <RatingInput
              label={t("metadata.rating")}
              value={draft.rating ?? null}
              onChange={(rating) => setDraft((current) => ({ ...current, rating }))}
            />
            {draft.rating === undefined ? (
              <Button variant="link" size="sm" onClick={() => setDraft((current) => ({ ...current, rating: null }))}>
                {t("batchEdit.clearRatings")}
              </Button>
            ) : (
              <Button
                variant="link"
                size="sm"
                onClick={() => setDraft((current) => ({ ...current, rating: undefined }))}
              >
                {t("batchEdit.keepRatings")}
              </Button>
            )}
          </div>
          {/* Empty stars mean "left alone" until ratings are cleared: say which. */}
          {draft.rating === null && (
            <Caption className="mt-1 block text-fg-muted">{t("batchEdit.ratingCleared")}</Caption>
          )}
        </section>

        <section className="grid grid-cols-2 gap-x-4 gap-y-3">{BATCH_FIELDS.map(fieldInput)}</section>

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button variant="ghost" size="sm" onClick={close}>
            {t("actions.cancel")}
          </Button>
          <Button variant="solid" size="sm" type="submit" disabled={isEmptyBooksEdit(edit) || saving}>
            {t("details.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
