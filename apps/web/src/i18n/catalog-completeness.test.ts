import { expect, test } from "bun:test";
import { DEFAULT_LOCALE, LOCALES, NAMESPACES } from "./config";

type Catalog = { [key: string]: string | Catalog };

const PLURAL_FORM = /_(zero|one|two|few|many|other)$/;

/**
 * Every string by its path. The forms of a counted phrase are one entry,
 * since each language has its own (`scripts/check-plural-forms.ts` checks them).
 */
function strings(catalog: Catalog, path = ""): Map<string, string> {
  const found = new Map<string, string>();
  for (const [key, value] of Object.entries(catalog)) {
    if (typeof value === "string") found.set(path + key.replace(PLURAL_FORM, ""), value);
    else for (const [inner, text] of strings(value, `${path}${key}.`)) found.set(inner, text);
  }
  return found;
}

const load = async (locale: string, namespace: string): Promise<Map<string, string>> =>
  strings(await Bun.file(new URL(`./locales/${locale}/${namespace}.json`, import.meta.url)).json());

/** The names a string interpolates, whatever their format: `{{count, number}}` is `count`. */
const placeholders = (text: string) =>
  [...new Set([...text.matchAll(/\{\{\s*(\w+)[^}]*\}\}/g)].map((match) => match[1]))].sort();

// i18next renders the English string for a key a catalog lacks, so a gap shows
// up as English among translated text and as nothing in the types or the log.
test("every language has every string the English catalogs have, with the same values in it", async () => {
  const gaps: string[] = [];
  for (const namespace of NAMESPACES) {
    const source = await load(DEFAULT_LOCALE, namespace);
    for (const locale of LOCALES) {
      const catalog = await load(locale, namespace);
      for (const [key, text] of source) {
        const translated = catalog.get(key);
        // What stands between two sentences is nothing in Chinese and Japanese.
        if (translated === undefined || (text.trim() && !translated.trim()))
          gaps.push(`${locale}/${namespace}: ${key} is missing`);
        else if (placeholders(translated).join() !== placeholders(text).join())
          gaps.push(
            `${locale}/${namespace}: ${key} fills in ${placeholders(translated).join()}, not ${placeholders(text).join()}`,
          );
      }
      for (const key of catalog.keys())
        if (!source.has(key)) gaps.push(`${locale}/${namespace}: ${key} is not in English`);
    }
  }
  expect(gaps).toEqual([]);
});
