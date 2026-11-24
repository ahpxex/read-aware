import { useState } from "react";
import {
  resolvedMetadataValue,
  type BookMetadataRecord,
  type MetadataContributor,
  type MetadataField,
  type MetadataIdentifier,
} from "@read-aware/core";
import { Body, Button, Caption, DefinitionList, InlineError, RatingInput, Tag, TagInput } from "@read-aware/ui";
import { formatNumber, i18n, useTranslation, type ErrorDescription } from "../../../i18n";

/** How an extension field a provider declared is shown. */
export type ExtensionFieldDeclaration = {
  label: string;
  type: "text" | "number" | "rating" | "url" | "date" | "list";
  /** A rating's scale (Douban rates out of 10); stars show it out of 5. Default 5. */
  max?: number;
};

export type BookMetadataSectionProps = {
  record: BookMetadataRecord | null;
  loadFailure: ErrorDescription | null;
  onRetry: () => void;
  /** Omitted: rating and tags are shown, not edited. */
  onRate?: (rating: number | null) => void;
  onTagsChange?: (tags: string[]) => void;
  tagSuggestions: string[];
  /** Declared extension fields by key; undeclared ones (an uninstalled provider's) are not shown. */
  extensions?: Readonly<Record<string, ExtensionFieldDeclaration>>;
  /** A provider's display name for `plugin:<id>` sources. */
  providerName?: (providerId: string) => string;
  /** Active metadata providers the book can be looked up with. */
  providers?: Array<{ pluginId: string; name: string }>;
  onLookUp?: (pluginId: string, name: string) => void;
  lookingUp?: string | null;
};

const DESCRIPTION_PREVIEW_CHARS = 280;
const PUBLIC_IDENTIFIERS = new Set(["isbn", "issn", "asin", "doi", "google", "goodreads", "douban", "oclc", "lccn"]);

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames([i18n.language], { type: "language" }).of(code) ?? code;
  } catch {
    // Not a language tag the platform knows: the tag itself is the best label.
    return code;
  }
}

/**
 * A book's rating, tags and descriptive fields as their sources resolve them
 * (docs/features/book-metadata.md). A value that is not the file's own says
 * where it came from, quietly, under its label.
 */
export function BookMetadataSection({
  record,
  loadFailure,
  onRetry,
  onRate,
  onTagsChange,
  tagSuggestions,
  extensions = {},
  providerName = (id) => id,
  providers = [],
  onLookUp,
  lookingUp = null,
}: BookMetadataSectionProps) {
  const { t } = useTranslation(["shelf", "common"]);
  const [expanded, setExpanded] = useState(false);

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

  const field = (key: string) => record.fields.find((entry) => entry.field === key);
  const source = (entry: MetadataField | undefined) =>
    !entry || entry.source === "file"
      ? null
      : entry.source === "user"
        ? t("metadata.sourceUser")
        : t("metadata.sourceProvider", { name: providerName(entry.source.slice("plugin:".length)) });
  const label = (text: string, entry: MetadataField | undefined) => {
    const from = source(entry);
    return from ? `${text} · ${from}` : text;
  };

  // The series shows under the title, with the book's identity.
  const items: Array<{ label: string; value: React.ReactNode }> = [];
  const authors = resolvedMetadataValue(record, "authors");
  if (Array.isArray(authors) && authors.length > 1)
    items.push({ label: label(t("metadata.authors"), field("authors")), value: authors.join(", ") });
  const contributors = resolvedMetadataValue(record, "contributors") as MetadataContributor[] | null | undefined;
  for (const contributor of contributors ?? []) {
    const role = t(`metadata.role.${contributor.role}`, { defaultValue: t("metadata.role.other") });
    items.push({ label: label(role, field("contributors")), value: contributor.name });
  }
  const subtitle = resolvedMetadataValue(record, "subtitle");
  if (subtitle) items.push({ label: label(t("metadata.subtitle"), field("subtitle")), value: subtitle });
  const publisher = resolvedMetadataValue(record, "publisher");
  if (publisher) items.push({ label: label(t("metadata.publisher"), field("publisher")), value: publisher });
  const published = resolvedMetadataValue(record, "published");
  if (published) items.push({ label: label(t("metadata.published"), field("published")), value: published });
  const language = resolvedMetadataValue(record, "language");
  if (language) items.push({ label: label(t("metadata.language"), field("language")), value: languageName(language) });
  const identifiers = resolvedMetadataValue(record, "identifiers") as MetadataIdentifier[] | null | undefined;
  for (const identifier of identifiers ?? []) {
    // Files' own bookkeeping ids (uuid, calibre, fb2 document ids) identify nothing for a reader.
    if (!PUBLIC_IDENTIFIERS.has(identifier.scheme)) continue;
    items.push({
      label: label(
        identifier.scheme === "isbn" ? t("metadata.isbn") : identifier.scheme.toUpperCase(),
        field("identifiers"),
      ),
      value: <span className="tabular-nums">{identifier.value}</span>,
    });
  }
  for (const entry of record.fields) {
    const declaration = extensions[entry.field];
    if (!declaration || entry.value === null || entry.value === undefined) continue;
    items.push({
      label: label(declaration.label, entry),
      value: extensionValue(entry.value, declaration, t("metadata.rating")),
    });
  }

  const subjects = resolvedMetadataValue(record, "subjects");
  const description = resolvedMetadataValue(record, "description");
  const long = typeof description === "string" && description.length > DESCRIPTION_PREVIEW_CHARS;
  const shown =
    typeof description === "string" && long && !expanded
      ? `${description.slice(0, DESCRIPTION_PREVIEW_CHARS).trimEnd()}…`
      : description;

  return (
    <section aria-label={t("metadata.information")} className="space-y-4 border-t border-border pt-4">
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
      {items.length > 0 && <DefinitionList variant="inline" items={items} />}
      {Array.isArray(subjects) && subjects.length > 0 && (
        <div className="space-y-1.5">
          <Caption className="block text-fg-subtle">{label(t("metadata.subjects"), field("subjects"))}</Caption>
          <div className="flex flex-wrap gap-1.5">
            {subjects.map((subject) => (
              <Tag key={subject} variant="outline">
                {subject}
              </Tag>
            ))}
          </div>
        </div>
      )}
      {onLookUp && providers.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {providers.map((provider) => (
            <Button
              key={provider.pluginId}
              variant="ghost"
              size="sm"
              disabled={lookingUp !== null}
              aria-busy={lookingUp === provider.pluginId}
              onClick={() => onLookUp(provider.pluginId, provider.name)}
            >
              {t("metadata.lookUp", { name: provider.name })}
            </Button>
          ))}
        </div>
      )}
      {typeof shown === "string" && shown && (
        <div className="space-y-1.5">
          <Caption className="block text-fg-subtle">{label(t("metadata.description"), field("description"))}</Caption>
          <Body className="whitespace-pre-line text-sm leading-6 text-fg">{shown}</Body>
          {long && (
            <Button variant="ghost" size="sm" onClick={() => setExpanded((value) => !value)}>
              {expanded ? t("metadata.showLess") : t("metadata.showMore")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function extensionValue(value: unknown, declaration: ExtensionFieldDeclaration, ratingLabel: string): React.ReactNode {
  switch (declaration.type) {
    case "rating":
      return typeof value === "number" ? (
        <span className="inline-flex items-center gap-2">
          <RatingInput
            label={`${declaration.label} ${ratingLabel}`}
            value={Math.round(Math.min(5, Math.max(0.5, (value / (declaration.max ?? 5)) * 5)) * 2) / 2}
            size={14}
          />
          <span className="tabular-nums text-fg-muted">{formatNumber(value)}</span>
        </span>
      ) : (
        String(value)
      );
    case "number":
      return typeof value === "number" ? formatNumber(value) : String(value);
    case "list":
      return Array.isArray(value) ? value.map(String).join(", ") : String(value);
    case "url":
      return typeof value === "string" ? <span className="break-all">{value}</span> : String(value);
    default:
      return typeof value === "string" ? value : JSON.stringify(value);
  }
}
