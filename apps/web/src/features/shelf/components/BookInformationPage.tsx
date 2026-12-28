import type { ReactNode, Ref } from "react";
import type { MetadataField } from "@read-aware/core";
import { Body, Button, Caption, DefinitionList, RatingInput, ScrollArea, Tag } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { formatNumber, i18n, useTranslation } from "@/i18n";
import {
  hasBookInformation,
  languageName,
  type BookInformation,
  type BookInformationEntry,
  type ExtensionFieldDeclaration,
} from "../lib/book-information";
import { BookDetailsPageHeader } from "./BookDetailsPageHeader";

type BookInformationPageProps = {
  information: BookInformation;
  /** A provider's display name for `plugin:<id>` sources. */
  providerName: (providerId: string) => string;
  /** Active metadata providers the book can be looked up with. */
  providers: Array<{ pluginId: string; name: string }>;
  onLookUp?: (pluginId: string, name: string) => void;
  lookingUp: string | null;
  onBack: () => void;
  /** Focus lands here on entry, so the way back is the first stop. */
  backRef?: Ref<HTMLButtonElement>;
};

/**
 * The book details dialog's information page: every descriptive field the
 * book's sources resolve (docs/features/book-metadata.md), its subjects and
 * its full description, and the providers it can be looked up with. The
 * details page keeps what the reader adds (rating, tags) and opens this page
 * from a single row, so the dialog never shows all of it at once.
 *
 * A value that is not the file's own says where it came from, quietly, under
 * its label. Only the fields scroll; the way back and the lookups stay put.
 */
export function BookInformationPage({
  information,
  providerName,
  providers,
  onLookUp,
  lookingUp,
  onBack,
  backRef,
}: BookInformationPageProps) {
  const { t } = useTranslation(["shelf", "common"]);

  const label = (text: string, field: MetadataField | undefined) => {
    if (!field || field.source === "file") return text;
    const from =
      field.source === "user"
        ? t("metadata.sourceUser")
        : t("metadata.sourceProvider", { name: providerName(field.source.slice("plugin:".length)) });
    return `${text} · ${from}`;
  };

  const entryLabel = (entry: BookInformationEntry): string => {
    switch (entry.kind) {
      case "authors":
        return t("metadata.authors");
      case "contributor":
        return t(`metadata.role.${entry.role}`, { defaultValue: t("metadata.role.other") });
      case "standard":
        return t(`metadata.${entry.key}`);
      case "identifier":
        return entry.scheme === "isbn" ? t("metadata.isbn") : entry.scheme.toUpperCase();
      case "extension":
        return entry.declaration.label;
    }
  };
  const items = information.entries.map((entry) => ({
    label: label(entryLabel(entry), entry.field),
    value: entryValue(entry, t("metadata.rating")),
  }));
  const { subjects, description } = information;
  const lookups = onLookUp ? providers : [];

  return (
    // The dialog's frame has no padding: the fields scroll to its edge, and
    // each part insets itself (its height is the 34rem page plus that inset).
    <div className="flex max-h-[min(calc(min(34rem,70vh)_+_3rem),var(--ra-overlay-room))] flex-col">
      <BookDetailsPageHeader title={t("metadata.information")} onBack={onBack} backRef={backRef} />
      <ScrollArea className="min-h-0 flex-1">
        <div className={cn("px-6", lookups.length === 0 && "pb-6")}>
          {hasBookInformation(information) ? (
            <div className="space-y-4">
              {items.length > 0 && <DefinitionList variant="inline" items={items} />}
              {subjects && (
                <div className="space-y-1.5">
                  <Caption className="block text-fg-subtle">{label(t("metadata.subjects"), subjects.field)}</Caption>
                  <div className="flex flex-wrap gap-1.5">
                    {subjects.values.map((subject) => (
                      <Tag key={subject} variant="outline">
                        {subject}
                      </Tag>
                    ))}
                  </div>
                </div>
              )}
              {description && (
                <div className="space-y-1.5">
                  <Caption className="block text-fg-subtle">
                    {label(t("metadata.description"), description.field)}
                  </Caption>
                  <Body size="sm" className="whitespace-pre-line">
                    {description.text}
                  </Body>
                </div>
              )}
            </div>
          ) : (
            <Body size="sm" className="text-fg-muted">
              {t("metadata.noInformation")}
            </Body>
          )}
        </div>
      </ScrollArea>
      {lookups.length > 0 && onLookUp && (
        <div className="mx-6 mb-6 mt-4 flex shrink-0 flex-wrap gap-2 border-t border-border pt-3">
          {lookups.map((provider) => (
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
    </div>
  );
}

function entryValue(entry: BookInformationEntry, ratingLabel: string): ReactNode {
  switch (entry.kind) {
    case "authors":
      return entry.names.join(", ");
    case "contributor":
      return entry.name;
    case "standard":
      return entry.key === "language" ? languageName(entry.value, i18n.language) : entry.value;
    case "identifier":
      return <span className="tabular-nums">{entry.value}</span>;
    case "extension":
      return extensionValue(entry.value, entry.declaration, ratingLabel);
  }
}

function extensionValue(value: unknown, declaration: ExtensionFieldDeclaration, ratingLabel: string): ReactNode {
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
