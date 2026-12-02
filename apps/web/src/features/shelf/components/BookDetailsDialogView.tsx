import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useAtomValue } from "jotai";
import { CaretRight, ImageSquare } from "@phosphor-icons/react";
import {
  Body,
  Button,
  Caption,
  Dialog,
  DropdownMenu,
  InlineError,
  Progress,
  ScrollArea,
  TextField,
  Toggle,
  iconButtonClassName,
} from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { formatNumber, formatPercent, i18n, useTranslation } from "../../../i18n";
import { describeErrorCode } from "../../../i18n/describe-error";
import { readingStatsAtom } from "../../../state/ui";
import type { BookMetadataPatch, LibraryBook } from "../../library";
import { formatReadingDuration, getBookReadingStats } from "../../reader";
import type { BookDetailsMarks } from "../hooks/useBookDetailsMarks";
import type { BookSpoilerProtection } from "../hooks/useBookSpoilerProtection";
import type { BookMetadataState } from "../hooks/useBookMetadata";
import type { BookCoverControls } from "../hooks/useBookCover";
import { BookMetadataForm, type BookMetadataEdit } from "./BookMetadataForm";
import { BookRatingAndTags } from "./BookRatingAndTags";
import { BookInformationPage } from "./BookInformationPage";
import {
  bookInformation,
  bookInformationSummary,
  hasBookInformation,
  type ExtensionFieldDeclaration,
} from "../lib/book-information";
import { BookCoverPlaceholder } from "./BookCoverPlaceholder";
import { BookMarksPage, type BookMarksFilter } from "./BookMarksPage";

export type BookDetailsDialogViewProps = {
  book: LibraryBook;
  open: boolean;
  onClose: () => void;
  /** When provided, the dialog offers inline editing of title/author. */
  onUpdateMetadata?: (patch: BookMetadataPatch) => void;
  /** The book's highlights and notes; the container observes them. */
  marks: BookDetailsMarks;
  /** The reader's spoiler-protection choice for this book; omitted where it cannot be saved. */
  spoilerProtection?: BookSpoilerProtection;
  /** Descriptive metadata, tags and rating; omitted where the library cannot be read. */
  metadata?: BookMetadataState;
  /** Extension fields providers declared, by key. */
  extensionFields?: Readonly<Record<string, ExtensionFieldDeclaration>>;
  providerName?: (providerId: string) => string;
  /** Active metadata providers the book can be looked up with. */
  providers?: Array<{ pluginId: string; name: string }>;
  /** Choosing the book's own cover; omitted where a cover cannot be kept. */
  cover?: BookCoverControls | null;
};

/** A single labelled figure in the stat strip. */
function DetailStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <Caption className="block text-fg-subtle">{label}</Caption>
      <Body className="truncate text-sm font-medium tabular-nums text-fg">{value}</Body>
    </div>
  );
}

/** A figure that opens the list it counts. */
function OpenableStat({
  label,
  value,
  buttonRef,
  onOpen,
}: {
  label: string;
  value: string;
  buttonRef: (node: HTMLButtonElement | null) => void;
  onOpen: () => void;
}) {
  return (
    // oxlint-disable-next-line react/forbid-elements -- a stat-strip figure that opens the list it counts; Button's padding and type scale would break the strip's alignment
    <button
      ref={buttonRef}
      type="button"
      onClick={onOpen}
      className="group -m-1.5 min-w-0 rounded-control p-1.5 text-left transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
    >
      <Caption className="block text-fg-subtle">{label}</Caption>
      <Body as="span" className="flex items-center gap-1 text-sm font-medium tabular-nums text-fg">
        <span className="truncate">{value}</span>
        <CaretRight
          size={12}
          aria-hidden="true"
          className="shrink-0 text-fg-subtle transition-colors group-hover:text-fg"
        />
      </Body>
    </button>
  );
}

/**
 * The book's format and a glimpse of what its sources describe (publisher,
 * date, language), as one quiet line under its identity that opens the
 * information page.
 */
function InformationLine({
  format,
  summary,
  buttonRef,
  onOpen,
}: {
  format: string;
  summary: string | null;
  buttonRef: (node: HTMLButtonElement | null) => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation("shelf");
  return (
    // oxlint-disable-next-line react/forbid-elements -- a caption-sized line of the book's identity that opens its information; Button's height and type scale would break the identity block
    <button
      ref={buttonRef}
      type="button"
      onClick={onOpen}
      className="group -mx-1.5 -my-0.5 flex max-w-full items-center gap-1 rounded-control px-1.5 py-0.5 text-left transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
    >
      <Caption as="span" className="min-w-0 truncate text-fg-subtle transition-colors group-hover:text-fg-muted">
        <span className="sr-only">{t("metadata.information")}: </span>
        <span className="uppercase tracking-wide">{format}</span>
        {summary && ` · ${summary}`}
      </Caption>
      <CaretRight
        size={12}
        aria-hidden="true"
        className="shrink-0 text-fg-subtle transition-colors group-hover:text-fg"
      />
    </button>
  );
}

type Page = { kind: "details" } | { kind: "marks"; from: "highlight" | "note" } | { kind: "information" };

/** Where focus returns on the details page: the count or row that opened the page left. */
type ReturnTarget = "highlight" | "note" | "information";

const NO_PROVIDERS: Array<{ pluginId: string; name: string }> = [];
const NO_EXTENSIONS: Readonly<Record<string, ExtensionFieldDeclaration>> = {};

/** The details dialog's shell. Its content renders only while the dialog is
 * present: every cover on the shelf has one, and a closed one must cost
 * nothing when what the content observes changes.
 *
 * The shell has no padding of its own: each page insets its content and owns
 * its scrolling, so whatever scrolls runs to the dialog's edge and its
 * scrollbar sits there, not a margin's width inside it. */
export function BookDetailsDialogFrame({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation("shelf");
  return (
    <Dialog open={open} onClose={onClose} aria-label={t("details.title")} className="max-w-lg overflow-hidden p-0">
      {children}
    </Dialog>
  );
}

/**
 * Book details: cover and identity (with inline title/author editing for
 * correcting auto-detected metadata), reading progress and headline figures.
 * The reader's own stars and tags sit with the identity, beside the cover.
 * The highlight and note counts open a second page in the same dialog that
 * lists, filters and searches the book's marks; the format line under the
 * author opens another with everything the book's sources describe, so the
 * details never show all of it at once. The exhaustive reading breakdown
 * lives on the Stats page.
 *
 * No visible title: the cover and the book's own title already say what the
 * dialog is; the accessible name still does.
 */
export function BookDetailsDialogView(props: BookDetailsDialogViewProps) {
  return (
    <BookDetailsDialogFrame open={props.open} onClose={props.onClose}>
      <BookDetailsPanel {...props} />
    </BookDetailsDialogFrame>
  );
}

/** The dialog's content (see BookDetailsDialogView); mounted only while it is present. */
export function BookDetailsPanel({
  book,
  open,
  onClose,
  onUpdateMetadata,
  marks,
  spoilerProtection,
  metadata,
  extensionFields = NO_EXTENSIONS,
  providerName = (id) => id,
  providers = NO_PROVIDERS,
  cover,
}: BookDetailsDialogViewProps) {
  const { t } = useTranslation(["shelf", "common"]);
  const store = useAtomValue(readingStatsAtom);
  const readingTime = formatReadingDuration(getBookReadingStats(store, book.id).totalMs);
  const highlightCount = marks.marks.filter((mark) => mark.type === "highlight").length;
  const noteCount = marks.marks.length - highlightCount;
  const countsKnown = !marks.loadFailed && !marks.isLoading;
  const failure = marks.loadFailed ? describeErrorCode(marks.loadErrorCode) : null;

  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const [page, setPage] = useState<Page>({ kind: "details" });
  const [filter, setFilter] = useState<BookMarksFilter>("all");
  const [query, setQuery] = useState("");
  const formId = useId();
  const backRef = useRef<HTMLButtonElement | null>(null);
  const returnRefs = useRef<Partial<Record<ReturnTarget, HTMLButtonElement | null>>>({});
  /** Where focus goes after a page change; consumed by the effect below. */
  const pendingFocus = useRef<"back" | ReturnTarget | null>(null);

  const record = metadata?.record ?? null;
  const information = useMemo(
    () => (record ? bookInformation(record, extensionFields, book.authorSort ?? null) : null),
    [record, extensionFields, book.authorSort],
  );
  const canLookUp = Boolean(metadata) && providers.length > 0;
  // The row exists when its page has something to show or to look up with.
  const informationRow =
    information && (hasBookInformation(information) || canLookUp)
      ? { summary: bookInformationSummary(information, i18n.language) }
      : null;

  // Reset whenever the dialog (re)opens or the book changes — not on close,
  // which would swap the page while the dialog is still fading out — so a
  // search or a second page never carries over.
  useEffect(() => {
    if (open) {
      setPage({ kind: "details" });
      setFilter("all");
      setQuery("");
    }
  }, [open, book.id]);

  // A cancelled edit never carries over either, and the drafts follow the
  // book's title and author when they change underneath (an edit elsewhere),
  // without moving the reader off the page they are on.
  useEffect(() => {
    if (open) {
      setEditing(false);
      setTitle(book.title);
      setAuthor(book.author);
    }
  }, [open, book.id, book.title, book.author]);

  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    (target === "back" ? backRef.current : returnRefs.current[target])?.focus();
  }, [page]);

  function openMarks(from: "highlight" | "note") {
    pendingFocus.current = "back";
    setFilter(from);
    setQuery("");
    setPage({ kind: "marks", from });
  }

  function openInformation() {
    pendingFocus.current = "back";
    setPage({ kind: "information" });
  }

  function backToDetails() {
    if (page.kind !== "details") pendingFocus.current = page.kind === "marks" ? page.from : "information";
    setPage({ kind: "details" });
  }

  function handleSave() {
    onUpdateMetadata?.({ title, author });
    setEditing(false);
  }

  function handleEdit(edit: BookMetadataEdit) {
    // The authors line follows the authors field (book.metadataEdited carries both).
    if (edit.title !== book.title) onUpdateMetadata?.({ title: edit.title });
    if (Object.keys(edit.fields).length || edit.reset.length)
      void metadata?.saveFields({ fields: edit.fields, reset: edit.reset });
    setEditing(false);
  }

  function handleCancel() {
    setTitle(book.title);
    setAuthor(book.author);
    setEditing(false);
  }

  const countStat = (kind: "highlight" | "note", label: string, count: number) =>
    countsKnown && count > 0 ? (
      <OpenableStat
        label={label}
        value={formatNumber(count)}
        buttonRef={(node) => {
          returnRefs.current[kind] = node;
        }}
        onOpen={() => openMarks(kind)}
      />
    ) : (
      <DetailStat label={label} value={countsKnown ? formatNumber(count) : "-"} />
    );

  return (
    <>
      {page.kind === "marks" ? (
        <BookMarksPage
          marks={marks.marks}
          chapters={marks.chapters}
          isLoading={marks.isLoading}
          loadFailed={marks.loadFailed}
          loadErrorCode={marks.loadErrorCode}
          onRetry={marks.retry}
          filter={filter}
          onFilterChange={setFilter}
          query={query}
          onQueryChange={setQuery}
          onBack={backToDetails}
          backRef={backRef}
          onOpenPassage={marks.openPassage}
          onDelete={marks.remove}
        />
      ) : page.kind === "information" && information ? (
        <BookInformationPage
          information={information}
          providerName={providerName}
          providers={providers}
          onLookUp={metadata?.lookUp}
          lookingUp={metadata?.lookingUp ?? null}
          onBack={backToDetails}
          backRef={backRef}
        />
      ) : (
        <ScrollArea className="max-h-[85vh]">
          <div className="space-y-5 p-6">
            {/* Cover + identity (editable) */}
            <div className="flex gap-4">
              <div className="group relative w-24 shrink-0 self-start">
                <div className="aspect-[2/3] overflow-hidden rounded-mark shadow-md">
                  {book.coverUrl ? (
                    <img src={book.coverUrl} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <BookCoverPlaceholder title={book.title} author={book.author} format={book.format} />
                  )}
                </div>
                {cover && (
                  // pointer-coarse: no hover on touch — keep the control visible.
                  <DropdownMenu
                    align="left"
                    triggerLabel={t("cover.change")}
                    className={cn(
                      "absolute bottom-1.5 right-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100",
                      cover.busy && "opacity-100",
                    )}
                    trigger={
                      <span
                        aria-busy={cover.busy}
                        className={cn(
                          iconButtonClassName({ size: "sm" }),
                          "bg-[var(--ra-main-surface-color)] text-fg shadow-sm hover:bg-[var(--ra-main-surface-color)]",
                        )}
                      >
                        <ImageSquare size={15} aria-hidden="true" />
                      </span>
                    }
                    items={[
                      { label: t("cover.choose"), onClick: cover.choose, disabled: cover.busy },
                      ...(cover.chosen
                        ? [{ label: t("cover.reset"), onClick: cover.reset, disabled: cover.busy }]
                        : []),
                    ]}
                  />
                )}
              </div>
              <div className="min-w-0 flex-1">
                {editing && !metadata ? (
                  <div className="space-y-3">
                    <TextField
                      label={t("details.fieldTitle")}
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                    />
                    <TextField
                      label={t("details.fieldAuthor")}
                      value={author}
                      onChange={(event) => setAuthor(event.target.value)}
                    />
                  </div>
                ) : (
                  <>
                    <Body as="h2" className="break-words font-serif text-lg font-medium leading-snug text-fg">
                      {book.title}
                    </Body>
                    <Body className="mt-1 break-words text-sm text-fg-muted">{book.author}</Body>
                    {book.series && (
                      <Caption className="mt-1 block text-fg-muted">
                        {typeof book.seriesIndex === "number"
                          ? t("metadata.seriesEntry", { series: book.series, index: formatNumber(book.seriesIndex) })
                          : book.series}
                      </Caption>
                    )}
                    <div className="mt-2">
                      {informationRow && !editing ? (
                        <InformationLine
                          format={book.format}
                          summary={informationRow.summary}
                          buttonRef={(node) => {
                            returnRefs.current.information = node;
                          }}
                          onOpen={openInformation}
                        />
                      ) : (
                        <Caption className="block uppercase tracking-wide text-fg-subtle">{book.format}</Caption>
                      )}
                    </div>
                    {metadata?.record && (
                      <div className="mt-3">
                        <BookRatingAndTags
                          record={metadata.record}
                          onRate={metadata.setRating}
                          onTagsChange={metadata.setTags}
                          tagSuggestions={metadata.tagSuggestions}
                        />
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {editing && metadata && (
              <BookMetadataForm
                formId={formId}
                title={book.title}
                author={book.author}
                authorSort={book.authorSort ?? null}
                record={metadata.record}
                onSubmit={handleEdit}
              />
            )}

            {/* Reading progress */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Caption className="text-fg-subtle">{t("details.progress")}</Caption>
                <Caption className="tabular-nums text-fg-muted">
                  {book.progressPercent > 0 ? formatPercent(book.progressPercent) : t("status.notStarted")}
                </Caption>
              </div>
              <Progress value={book.progressPercent} size="sm" />
            </div>

            {/* Headline figures; the mark counts open their list. */}
            <div className="grid grid-cols-3 gap-3 border-t border-border pt-4">
              <DetailStat label={t("details.fieldReading")} value={readingTime} />
              {countStat("highlight", t("details.highlights"), highlightCount)}
              {countStat("note", t("details.notes"), noteCount)}
            </div>
            {marks.loadFailed && (
              <InlineError
                compact
                onRetry={failure?.retryable ? marks.retry : undefined}
                retryLabel={t("common:errorBoundary.retry")}
              >
                {failure?.body ?? t("common:errors.generic")}
              </InlineError>
            )}

            {metadata?.loadFailure && !metadata.record && (
              <InlineError
                compact
                onRetry={metadata.loadFailure.retryable ? metadata.retry : undefined}
                retryLabel={t("common:errorBoundary.retry")}
              >
                {t("metadata.loadFailed")}
              </InlineError>
            )}

            {spoilerProtection && (
              <div className="flex items-start justify-between gap-4 border-t border-border pt-4">
                <div className="min-w-0">
                  <Body className="text-sm text-fg">{t("details.spoilerProtection")}</Body>
                  <Caption className="mt-0.5 block text-fg-muted">{t("details.spoilerProtectionHint")}</Caption>
                </div>
                <Toggle
                  aria-label={t("details.spoilerProtection")}
                  checked={spoilerProtection.enabled}
                  disabled={spoilerProtection.saving}
                  aria-busy={spoilerProtection.saving}
                  onChange={spoilerProtection.setEnabled}
                  className="shrink-0 pt-0.5"
                />
              </div>
            )}

            {/* Actions */}
            <div className="flex justify-end gap-2 pt-1">
              {editing ? (
                <>
                  <Button variant="ghost" size="sm" onClick={handleCancel}>
                    {t("actions.cancel")}
                  </Button>
                  {metadata ? (
                    <Button variant="solid" size="sm" type="submit" form={formId} disabled={metadata.saving}>
                      {t("details.save")}
                    </Button>
                  ) : (
                    <Button variant="solid" size="sm" onClick={handleSave}>
                      {t("details.save")}
                    </Button>
                  )}
                </>
              ) : (
                <>
                  {onUpdateMetadata && (
                    <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
                      {t("details.edit")}
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" onClick={onClose}>
                    {t("actions.close")}
                  </Button>
                </>
              )}
            </div>
          </div>
        </ScrollArea>
      )}
    </>
  );
}
