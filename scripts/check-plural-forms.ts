/**
 * Checks that every counted phrase in the i18next catalogs takes exactly the
 * plural forms its language uses.
 *
 * i18next picks `key_one`, `key_few`, `key_many`… by `Intl.PluralRules` for the
 * language it renders, so a form a catalog leaves out falls back to English and a
 * form the language never selects is dead copy. Russian needs one/few/many/other,
 * French and Spanish need a `many` form (a million: "1 000 000 de livres"),
 * Japanese and Chinese only `other`. Gaps of that kind went unnoticed until each
 * surface happened to be read in that language with that number, so the forms
 * are checked for every catalog instead:
 *
 * - each plural family (`<stem>_<category>` keys) has exactly the categories
 *   `Intl.PluralRules(locale).resolvedOptions().pluralCategories` yields;
 * - a stem is either a plural family or a plain key, never both: a plain twin
 *   is a fallback that hides a missing form;
 * - a phrase counted in the source language (English) is counted in every
 *   other language, and the other way round, since the call site passes
 *   `count` for one and not the other;
 * - `{{count}}` only appears in a plural family: a plain key that interpolates
 *   it reads "1 books" or "1 livres";
 * - a form the language also selects for numbers other than 1 shows the
 *   number. Russian reads 21 with its `one` form and French reads 0 with
 *   its, so a `one` form saying "this book" or naming one title tells a
 *   Russian reader that 21 books are one. Copy for exactly one item is its
 *   own key, which the call site picks when the count is 1
 *   (`removeBooks.bodySingle`);
 * - in the source language, a plain key does not put a placeholder right
 *   before a plural noun ("{{limit}} credits"). Words ending in `s` that are
 *   verbs ("{{name}} uses …") are listed in `VERBS`; add one there when a new
 *   string trips this on a verb.
 *
 * The desktop app's catalogs (`apps/web/src/i18n/locales/<locale>/<ns>.json`)
 * and the landing site's (`apps/landing/src/i18n/resources/<locale>.<ns>.json`)
 * are i18next catalogs and are checked. Plugins keep their copy in TypeScript
 * string tables, not i18next catalogs: their counted copy picks a form with
 * `Intl.PluralRules` itself or is phrased so no word agrees with the number.
 *
 *   bun scripts/check-plural-forms.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** One catalog file: a namespace of one language. */
export type Catalog = { file: string; locale: string; namespace: string; json: unknown };

export type Finding = { file: string; key: string; problem: string };

const SOURCE_LOCALE = "en";
const PLURAL_KEY = /^(.*)_(zero|one|two|few|many|other)$/;
/** `{{count}}`, also with a format (`{{count, number}}`). */
const COUNT = /\{\{\s*count\s*(?:,[^}]*)?\}\}/;
/** A placeholder followed by one lowercase word ending in a single `s`. */
const PLACEHOLDER_BEFORE_PLURAL = /\{\{\s*(\w+)\s*(?:,[^}]*)?\}\} ([a-z]+[^s\W]s)\b/g;

/**
 * Third-person verbs that follow a placeholder in English copy ("{{name}} uses
 * …", "{{version}} is …"). They end in `s` like a plural noun but agree with
 * nothing countable.
 */
const VERBS = new Set([
  "is",
  "was",
  "has",
  "does",
  "asks",
  "uses",
  "stops",
  "includes",
  "needs",
  "wants",
  "exists",
  "runs",
  "reads",
  "keeps",
  "takes",
  "adds",
  "works",
  "supports",
  "requires",
  "contains",
  "returns",
  "replaces",
  "sends",
  "starts",
  "shows",
  "opens",
  "says",
  "looks",
  "seems",
  "belongs",
  "comes",
  "goes",
  "gets",
  "lets",
  "makes",
  "grants",
]);

function strings(node: unknown, path: string, into: [string, string][] = []): [string, string][] {
  if (typeof node === "string") into.push([path, node]);
  else if (node !== null && typeof node === "object") {
    for (const [key, child] of Object.entries(node)) strings(child, path ? `${path}.${key}` : key, into);
  }
  return into;
}

type Shape = {
  /** Plural stems, with the categories each has. */
  families: Map<string, Set<string>>;
  /** Plain keys, with their text. */
  plain: Map<string, string>;
};

function shape(catalog: Catalog): Shape {
  const families = new Map<string, Set<string>>();
  const plain = new Map<string, string>();
  for (const [key, text] of strings(catalog.json, "")) {
    const plural = PLURAL_KEY.exec(key);
    if (plural) {
      const stem = plural[1] as string;
      families.set(stem, (families.get(stem) ?? new Set()).add(plural[2] as string));
    } else plain.set(key, text);
  }
  return { families, plain };
}

function categories(locale: string): string[] {
  return new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
}

/** Whole numbers up to a thousand, a million and a few fractions: enough to meet every category. */
const SAMPLES = [...Array.from({ length: 1001 }, (_, n) => n), 1_000_000, 0.5, 1.5, 2.5];

/** A number other than 1 that `locale` reads with `category`, if any. */
function otherThanOne(locale: string, category: string): number | undefined {
  const rules = new Intl.PluralRules(locale);
  return SAMPLES.find((n) => n !== 1 && rules.select(n) === category);
}

const list = (forms: Iterable<string>) => [...forms].join(", ");

/** What is wrong with the counted phrases of one set of catalogs (one app's). */
export function pluralFindings(catalogs: Catalog[]): Finding[] {
  const findings: Finding[] = [];
  const shapes = new Map(catalogs.map((catalog) => [catalog, shape(catalog)]));
  const texts = new Map(catalogs.map((catalog) => [catalog, new Map(strings(catalog.json, ""))]));
  const source = new Map(
    catalogs
      .filter((catalog) => catalog.locale === SOURCE_LOCALE)
      .map((catalog) => [catalog.namespace, shapes.get(catalog) as Shape]),
  );

  for (const catalog of catalogs) {
    const { families, plain } = shapes.get(catalog) as Shape;
    const report = (key: string, problem: string) => findings.push({ file: catalog.file, key, problem });
    const needed = categories(catalog.locale);

    for (const [stem, forms] of families) {
      const missing = needed.filter((form) => !forms.has(form));
      const unused = [...forms].filter((form) => !needed.includes(form));
      if (missing.length > 0) report(stem, `lacks the ${list(missing)} form(s) ${catalog.locale} uses`);
      if (unused.length > 0) report(stem, `has ${list(unused)} form(s), which ${catalog.locale} never selects`);
      if (plain.has(stem)) report(stem, "is both a plain key and a plural family; drop the plain key");
      for (const form of forms) {
        if (!needed.includes(form) || COUNT.test(texts.get(catalog)?.get(`${stem}_${form}`) ?? "")) continue;
        const number = otherThanOne(catalog.locale, form);
        if (number !== undefined) {
          report(
            `${stem}_${form}`,
            `leaves out {{count}}, but ${catalog.locale} also reads ${number} with this form; show the number, or give exactly one its own key`,
          );
        }
      }
    }

    const english = source.get(catalog.namespace);
    if (english && catalog.locale !== SOURCE_LOCALE) {
      for (const stem of english.families.keys()) {
        if (!families.has(stem) && plain.has(stem)) report(stem, `is counted in ${SOURCE_LOCALE} but not here`);
      }
      for (const stem of families.keys()) {
        if (!english.families.has(stem)) report(stem, `is counted here but not in ${SOURCE_LOCALE}`);
      }
    }

    for (const [key, text] of plain) {
      if (families.has(key)) continue;
      if (COUNT.test(text)) report(key, "interpolates {{count}} but has no plural forms");
      if (catalog.locale !== SOURCE_LOCALE) continue;
      for (const match of text.matchAll(PLACEHOLDER_BEFORE_PLURAL)) {
        const word = match[2] as string;
        if (!VERBS.has(word)) report(key, `puts {{${match[1]}}} before "${word}" without plural forms`);
      }
    }
  }
  return findings;
}

const ROOT = new URL("../", import.meta.url).pathname;

/** The desktop app's catalogs: `locales/<locale>/<namespace>.json`. */
function webCatalogs(): Catalog[] {
  const base = "apps/web/src/i18n/locales";
  return readdirSync(join(ROOT, base)).flatMap((locale) =>
    readdirSync(join(ROOT, base, locale))
      .filter((name) => name.endsWith(".json"))
      .map((name) => {
        const file = `${base}/${locale}/${name}`;
        return { file, locale, namespace: name.slice(0, -".json".length), json: readJson(file) };
      }),
  );
}

/** The landing site's catalogs: `resources/<locale>.<namespace>.json`. */
function landingCatalogs(): Catalog[] {
  const base = "apps/landing/src/i18n/resources";
  return readdirSync(join(ROOT, base))
    .filter((name) => /^[^.]+\.[^.]+\.json$/.test(name))
    .map((name) => {
      const [locale, namespace] = name.split(".") as [string, string];
      const file = `${base}/${name}`;
      return { file, locale, namespace, json: readJson(file) };
    });
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(join(ROOT, file), "utf8"));
}

if (import.meta.main) {
  const findings = [...pluralFindings(webCatalogs()), ...pluralFindings(landingCatalogs())];
  if (findings.length > 0) {
    console.error(`${findings.length} counted phrase(s) do not have the plural forms their language uses:`);
    for (const finding of findings) console.error(`  ${finding.file}  ${finding.key}: ${finding.problem}`);
    process.exit(1);
  }
  console.log("Every counted phrase has the plural forms its language uses.");
}
