/**
 * The plugin marketplace as the site shows it. The registry is the same file
 * the app reads; the Worker passes it on from GitHub, so a plugin's page
 * follows the marketplace without a new build of the site.
 */
import { gt, valid } from "semver";
import { type Locale } from "./i18n";
import { REGISTRY_PATH } from "./marketplace-registry";
import { MARKETPLACE_REPO_URL } from "./site";

export type PluginListing = {
  id: string;
  version: string;
  name: string;
  description: string;
  author: string;
  translations: Partial<Record<string, { name?: string; description?: string }>>;
};

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function isWithdrawn(id: string, version: string, withdrawn: unknown): boolean {
  const { plugins } = record(withdrawn);
  if (!Array.isArray(plugins)) return false;
  return plugins.map(record).some((entry) => {
    if (entry.id !== id) return false;
    const through = text(entry.through);
    return !(valid(through) && valid(version) && gt(version, through));
  });
}

/** The plugins of a registry; one that was withdrawn is not among them. */
export function parseRegistry(raw: unknown): PluginListing[] {
  const { plugins, withdrawn } = record(raw);
  if (!Array.isArray(plugins)) throw new Error("The registry has no plugins");
  return plugins.map(record).flatMap((entry) => {
    const id = text(entry.id);
    const version = text(entry.version);
    const name = text(entry.name);
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || !version || !name || isWithdrawn(id, version, withdrawn)) return [];
    const translations = Object.fromEntries(
      Object.entries(record(entry.translations)).map(([language, value]) => {
        const { name: translated, description } = record(value);
        return [language, { name: text(translated), description: text(description) }];
      }),
    );
    return [{ id, version, name, description: text(entry.description), author: text(entry.author), translations }];
  });
}

/** The site's locales as plugins name their translations. */
const PLUGIN_LOCALE: Record<Locale, string> = {
  en: "en",
  zh: "zh-Hans",
  "zh-hant": "zh-Hant",
  ja: "ja",
  fr: "fr",
  de: "de",
  ru: "ru",
  es: "es",
  ko: "ko",
  "pt-br": "pt-BR",
  it: "it",
  tr: "tr",
};

/** The name and description in the page's language, each falling back to the plugin's own. */
export function pluginText(plugin: PluginListing, locale: Locale): { name: string; description: string } {
  const translated = plugin.translations[PLUGIN_LOCALE[locale]];
  return { name: translated?.name || plugin.name, description: translated?.description || plugin.description };
}

export async function fetchPlugins(signal?: AbortSignal): Promise<PluginListing[]> {
  const response = await fetch(REGISTRY_PATH, { signal });
  if (!response.ok) throw new Error(`The registry answered ${response.status}`);
  return parseRegistry(await response.json());
}

export const pluginSourceUrl = (id: string) => `${MARKETPLACE_REPO_URL}/tree/main/plugins/${id}`;
/** Opens the plugin in an installed app, on a computer or a phone. */
export const pluginAppUrl = (id: string) => `readaware://plugins/${id}`;
