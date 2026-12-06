import { useCallback, useMemo } from "react";
import { useAtomValue } from "jotai";
import { useLocale } from "../../../i18n";
import { lookUpBookMetadata } from "../lib/metadata-lookup";
import type { PluginText } from "@read-aware/plugin-types";
import { resolvePluginText } from "../../../i18n/plugin-text";
import { metadataProvidersAtom } from "../state/plugin-store";

/** How a declared extension field shows; mirrors the shelf's ExtensionFieldDeclaration. */
export type MetadataFieldDeclaration = {
  label: string;
  type: "text" | "number" | "rating" | "url" | "date" | "list";
  max?: number;
};

export type MetadataProviders = {
  /** Active providers whose book grant reaches this book, with their display names. */
  providers: Array<{ pluginId: string; name: string }>;
  /** Declared extension fields of active providers, by full key. */
  fields: Record<string, MetadataFieldDeclaration>;
  /** A provider's display name; the plugin id when it is not active. */
  providerName(pluginId: string): string;
  /** Look a book up with one provider; resolves to how many fields it found. */
  lookUp(pluginId: string, bookId: string): Promise<number>;
};

const textIn = (value: PluginText, locale: string) =>
  typeof value === "string" ? value : resolvePluginText(value, locale);

/** The plugin metadata providers active now, as surfaces show and run them. */
export function useMetadataProviders(bookId: string): MetadataProviders {
  const registered = useAtomValue(metadataProvidersAtom);
  const locale = useLocale();
  const providers = useMemo(
    () =>
      registered
        .filter((provider) => provider.covers(bookId))
        .map((provider) => ({ pluginId: provider.pluginId, name: textIn(provider.name, locale) })),
    [registered, locale, bookId],
  );
  const fields = useMemo(() => {
    const declared: Record<string, MetadataFieldDeclaration> = {};
    for (const provider of registered)
      for (const field of provider.fields)
        declared[field.key] = { label: textIn(field.label, locale), type: field.type, max: field.max };
    return declared;
  }, [registered, locale]);
  const providerName = useCallback(
    (pluginId: string) => {
      const provider = registered.find((entry) => entry.pluginId === pluginId);
      return provider ? textIn(provider.name, locale) : pluginId;
    },
    [registered, locale],
  );
  return { providers, fields, providerName, lookUp: lookUpBookMetadata };
}
