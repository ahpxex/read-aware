import { useRef, useState } from "react";
import { ArrowCounterClockwise } from "@phosphor-icons/react";
import {
  resolvedMetadataValue,
  type BookMetadataRecord,
  type CoreMetadataField,
  type MetadataIdentifier,
} from "@read-aware/core";
import { IconButton, TextArea, TextField } from "@read-aware/ui";
import { useTranslation } from "@/i18n";

/** The editable standard fields, as the form holds them. */
type Draft = {
  title: string;
  authors: string;
  authorSort: string;
  subtitle: string;
  series: string;
  seriesIndex: string;
  publisher: string;
  published: string;
  language: string;
  isbn: string;
  description: string;
};

export type BookMetadataEdit = {
  title: string;
  /** The shelf's author line, when the authors changed. */
  author?: string;
  fields: Record<string, unknown>;
  reset: string[];
};

const isbnOf = (record: BookMetadataRecord | null) =>
  ((resolvedMetadataValue(record, "identifiers") as MetadataIdentifier[] | null | undefined) ?? []).find(
    (identifier) => identifier.scheme === "isbn",
  )?.value ?? "";

function draftOf(title: string, author: string, authorSort: string | null, record: BookMetadataRecord | null): Draft {
  const authors = resolvedMetadataValue(record, "authors");
  const index = resolvedMetadataValue(record, "seriesIndex");
  return {
    title,
    authors: Array.isArray(authors) && authors.length ? authors.join(", ") : author,
    authorSort: authorSort ?? "",
    subtitle: resolvedMetadataValue(record, "subtitle") ?? "",
    series: resolvedMetadataValue(record, "series") ?? "",
    seriesIndex: typeof index === "number" ? String(index) : "",
    publisher: resolvedMetadataValue(record, "publisher") ?? "",
    published: resolvedMetadataValue(record, "published") ?? "",
    language: resolvedMetadataValue(record, "language") ?? "",
    isbn: isbnOf(record),
    description: resolvedMetadataValue(record, "description") ?? "",
  };
}

const splitNames = (value: string) =>
  value
    .split(/[,，、;；]/)
    .map((name) => name.trim())
    .filter(Boolean);

/**
 * Turn the edited draft into the user's values: only what changed is written,
 * a cleared field becomes the user's explicit empty, and the ISBN replaces the
 * ISBN among the book's identifiers without touching the others.
 */
export function metadataEdit(
  initial: Draft,
  draft: Draft,
  record: BookMetadataRecord | null,
): Omit<BookMetadataEdit, "reset" | "title"> {
  const fields: Record<string, unknown> = {};
  const text = (key: "subtitle" | "authorSort" | "series" | "publisher" | "published" | "language" | "description") => {
    if (draft[key].trim() !== initial[key].trim()) fields[key] = draft[key].trim() || null;
  };
  (["subtitle", "authorSort", "series", "publisher", "published", "language", "description"] as const).forEach(text);
  if (draft.seriesIndex.trim() !== initial.seriesIndex.trim()) {
    const index = Number(draft.seriesIndex.trim());
    fields.seriesIndex = draft.seriesIndex.trim() && Number.isFinite(index) ? index : null;
  }
  let author: string | undefined;
  if (draft.authors.trim() !== initial.authors.trim()) {
    const names = splitNames(draft.authors);
    fields.authors = names.length ? names : null;
    author = names.join(", ");
  }
  if (draft.isbn.trim() !== initial.isbn.trim()) {
    const others = (
      (resolvedMetadataValue(record, "identifiers") as MetadataIdentifier[] | null | undefined) ?? []
    ).filter((identifier) => identifier.scheme !== "isbn");
    const identifiers = draft.isbn.trim() ? [...others, { scheme: "isbn", value: draft.isbn.trim() }] : others;
    fields.identifiers = identifiers.length ? identifiers : null;
  }
  return { fields, ...(author !== undefined ? { author } : {}) };
}

type BookMetadataFormProps = {
  title: string;
  author: string;
  /** The shelf row's effective sort name (docs/features/book-metadata.md, 排序名). */
  authorSort: string | null;
  record: BookMetadataRecord | null;
  /** Called once per edit; resetting a field is part of it. */
  onSubmit: (edit: BookMetadataEdit) => void;
  formId: string;
};

const FIELD_OF: Partial<Record<keyof Draft, CoreMetadataField>> = {
  authors: "authors",
  authorSort: "authorSort",
  subtitle: "subtitle",
  series: "series",
  seriesIndex: "seriesIndex",
  publisher: "publisher",
  published: "published",
  language: "language",
  isbn: "identifiers",
  description: "description",
};

/** Editing a book's title, authors and standard fields; the dialog owns Save and Cancel. */
export function BookMetadataForm({ title, author, authorSort, record, onSubmit, formId }: BookMetadataFormProps) {
  const { t } = useTranslation("shelf");
  const [initial] = useState(() => draftOf(title, author, authorSort, record));
  const [draft, setDraft] = useState(initial);
  const [reset, setReset] = useState<Set<CoreMetadataField>>(new Set());
  // A book is found by its title on every surface: the one field that cannot be cleared.
  const [titleMissing, setTitleMissing] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const edited = (key: keyof Draft) => {
    const field = FIELD_OF[key];
    return (
      field !== undefined &&
      !reset.has(field) &&
      record?.fields.some((entry) => entry.field === field && entry.source === "user")
    );
  };
  const set = (key: keyof Draft) => (value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const resetAction = (key: keyof Draft) =>
    edited(key) ? (
      <IconButton
        label={t("metadata.resetField")}
        size="sm"
        icon={<ArrowCounterClockwise size={14} />}
        onClick={() => {
          setReset((current) => new Set(current).add(FIELD_OF[key]!));
          setDraft((current) => ({ ...current, [key]: initial[key] }));
        }}
      />
    ) : undefined;

  const input = (key: keyof Draft, label: string, extra: { helperText?: string; inputMode?: "decimal" } = {}) => (
    <TextField
      label={label}
      value={draft[key]}
      onChange={(event) => set(key)(event.target.value)}
      trailingAction={resetAction(key)}
      {...extra}
    />
  );

  return (
    <form
      id={formId}
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!draft.title.trim()) {
          setTitleMissing(true);
          titleRef.current?.focus();
          return;
        }
        const change = metadataEdit(initial, draft, record);
        // A field reset to automatic is not also written.
        for (const field of reset) delete change.fields[field];
        onSubmit({ title: draft.title, ...change, reset: [...reset] });
      }}
    >
      <TextField
        ref={titleRef}
        label={t("details.fieldTitle")}
        value={draft.title}
        onChange={(event) => {
          set("title")(event.target.value);
          setTitleMissing(false);
        }}
        error={titleMissing ? t("details.titleMissing") : undefined}
      />
      {input("authors", t("metadata.authors"), { helperText: t("metadata.authorsHint") })}
      {input("authorSort", t("metadata.authorSort"), { helperText: t("metadata.authorSortHint") })}
      {input("subtitle", t("metadata.subtitle"))}
      <div className="grid grid-cols-[minmax(0,1fr)_9rem] gap-3">
        {input("series", t("metadata.series"))}
        {input("seriesIndex", t("metadata.seriesIndex"), { inputMode: "decimal" })}
      </div>
      {input("publisher", t("metadata.publisher"))}
      <div className="grid grid-cols-2 gap-3">
        {input("published", t("metadata.published"), { helperText: t("metadata.publishedHint") })}
        {input("language", t("metadata.language"))}
      </div>
      {input("isbn", t("metadata.isbn"))}
      <div className="relative">
        <TextArea
          label={t("metadata.description")}
          value={draft.description}
          rows={5}
          onChange={(event) => set("description")(event.target.value)}
        />
        <div className="absolute right-0 top-0">{resetAction("description")}</div>
      </div>
    </form>
  );
}
