import { foldCase } from "@read-aware/core";
import { i18n } from "./instance";
import type {
  PluginLocalizedText,
  PluginManifest,
  PluginManifestTranslation,
  PluginModelChoiceDeclaration,
  PluginScheduleDeclaration,
  PluginText,
} from "@read-aware/plugin-types";

/**
 * Contribution copy (`string | PluginLocalizedText`), resolved against the
 * CURRENT app language. Render sites call this inline; surfaces re-render on
 * language change through their own i18n subscriptions.
 */
export function contributionText(value: PluginText): string {
  return pluginTextIn(value, i18n.language);
}

/**
 * The plugin a contribution comes from, to stand beside its title; nothing
 * where the title already opens with it ("Dictionary: saved words" from Dictionary).
 */
export function contributionOrigin(entry: { title: PluginText; pluginName: PluginText }): string | undefined {
  const origin = contributionText(entry.pluginName);
  const title = foldCase(contributionText(entry.title));
  return title.startsWith(foldCase(origin)) ? undefined : origin;
}

/** Plugin copy in an explicit locale (a surface that already tracks one). */
export function pluginTextIn(value: PluginText, locale: string | null | undefined): string {
  return typeof value === "string" ? value : resolvePluginText(value, locale);
}

/**
 * The plugin's own default rendering, independent of the app language: for
 * model-facing text, logs and identifiers, which must not change with the UI.
 */
export function defaultPluginText(value: PluginText): string {
  return typeof value === "string" ? value : value.default;
}

/** Resolve plugin-owned copy without adding it to the host's i18next catalogs. */
export function resolvePluginText(value: PluginLocalizedText, locale?: string | null): string {
  if (!locale || !value.translations) return value.default;
  const requested = locale.toLowerCase();
  const exact = Object.entries(value.translations).find(([candidate]) => candidate.toLowerCase() === requested);
  if (exact) return exact[1];

  const base = requested.split("-")[0];
  const baseMatch = Object.entries(value.translations).find(([candidate]) => candidate.toLowerCase() === base);
  return baseMatch?.[1] ?? value.default;
}

/**
 * Every rendering of a piece of plugin copy, default first: search matches a
 * plugin by the name a user may know it under, not only the current language.
 */
export function pluginTextVariants(value: PluginText | undefined): string[] {
  if (value === undefined) return [];
  if (typeof value === "string") return [value];
  return [value.default, ...Object.values(value.translations ?? {})];
}

type ManifestTranslations = Record<string, PluginManifestTranslation> | undefined;

/**
 * One manifest display string as PluginText: the plain field is the default
 * and `manifest.translations` supplies the per-locale overrides, so the host
 * resolves it at render like any other contribution copy.
 */
function manifestText(
  fallback: string,
  translations: ManifestTranslations,
  pick: (entry: PluginManifestTranslation) => string | undefined,
): PluginText {
  const localized: Record<string, string> = {};
  for (const [locale, entry] of Object.entries(translations ?? {})) {
    const value = pick(entry);
    if (value) localized[locale] = value;
  }
  return Object.keys(localized).length > 0 ? { default: fallback, translations: localized } : fallback;
}

/** A plugin's display name. Also accepts a marketplace listing, which carries the same fields. */
export function pluginNameText(manifest: Pick<PluginManifest, "name" | "translations">): PluginText {
  return manifestText(manifest.name, manifest.translations, (entry) => entry.name);
}

export function pluginDescriptionText(
  manifest: Pick<PluginManifest, "description" | "translations">,
): PluginText | undefined {
  return manifest.description === undefined
    ? undefined
    : manifestText(manifest.description, manifest.translations, (entry) => entry.description);
}

/** The plugin's name in the current app language, for host chrome that renders it now. */
export function pluginDisplayName(manifest: Pick<PluginManifest, "name" | "translations">): string {
  return contributionText(pluginNameText(manifest));
}

/** The plugin's description in the current app language, when it has one. */
export function pluginDisplayDescription(
  manifest: Pick<PluginManifest, "description" | "translations">,
): string | undefined {
  const text = pluginDescriptionText(manifest);
  return text === undefined ? undefined : contributionText(text);
}

export function scheduleLabelText(
  manifest: Pick<PluginManifest, "translations">,
  schedule: Pick<PluginScheduleDeclaration, "id" | "label">,
): PluginText {
  return manifestText(schedule.label, manifest.translations, (entry) => entry.schedules?.[schedule.id]);
}

/** A declared model choice's label in the current app language (llm 1.8). */
export function modelChoiceLabel(
  manifest: Pick<PluginManifest, "translations">,
  choice: Pick<PluginModelChoiceDeclaration, "id" | "label">,
): string {
  return contributionText(
    manifestText(choice.label, manifest.translations, (entry) => entry.modelChoices?.[choice.id]),
  );
}
