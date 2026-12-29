/**
 * The app's words in its other languages, so that a test written with the
 * English ones can use the app in any of them. Read from the catalogs the app
 * itself reads, and the plugins' manifests: a word that is in neither fails the
 * test that says it.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { escapeRegExp } from "./ui";

const ROOT = join(import.meta.dir, "../../..");
const LOCALES = join(ROOT, "apps/web/src/i18n/locales");
const PLUGINS = join(ROOT, "plugins");

/** The languages a test goes through, as the language setting names them. */
export const LANGUAGES = {
  en: "English",
  de: "Deutsch",
  fr: "Français",
  ru: "Русский",
  ja: "日本語",
  "zh-Hans": "简体中文",
} as const;
export type Language = keyof typeof LANGUAGES;

type Json = string | { [key: string]: Json } | Json[];
const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Json;

/** Every English text of the catalogs and the plugins, with what `language` says for it: one text may have several. */
function dictionary(language: Language): Map<string, Set<string>> {
  const words = new Map<string, Set<string>>();
  const add = (english: string, said: string) =>
    words.set(english, (words.get(english) ?? new Set<string>()).add(said));
  const pair = (english: Json | undefined, said: Json | undefined): void => {
    if (typeof english === "string") {
      if (typeof said === "string") add(english, said);
    } else if (english && said && typeof said === "object") {
      for (const [key, value] of Object.entries(english)) pair(value, (said as Record<string, Json>)[key]);
    }
  };
  for (const catalog of readdirSync(join(LOCALES, "en")))
    pair(read(join(LOCALES, "en", catalog)), read(join(LOCALES, language, catalog)));

  // A manifest keeps a text beside its translations: { default, translations: { de: … } }.
  const texts = (value: Json): void => {
    if (typeof value === "string") return;
    const { default: english, translations } = value as Record<string, Json>;
    if (typeof english === "string") {
      add(english, english);
      if (translations && typeof translations === "object")
        pair(english, (translations as Record<string, Json>)[language]);
    }
    for (const part of Object.values(value)) texts(part);
  };
  for (const plugin of readdirSync(PLUGINS)) {
    const manifest = join(PLUGINS, plugin, "manifest.json");
    if (!existsSync(manifest)) continue;
    const content = read(manifest) as Record<string, Json>;
    if (typeof content.name === "string") add(content.name, content.name);
    // Its own name and description, and what it says of its parts, are listed by language at its end.
    const own = content.translations as Record<string, Json> | undefined;
    pair(content, own?.[language]);
    texts(content);
  }
  return words;
}

/** Says an English name in one language: the whole of it, or with `starts` how it begins. */
export type Say = (english: string, how?: "starts") => RegExp;

export function speaking(language: Language): Say {
  const words = dictionary(language);
  return (english, how) => {
    const said = words.get(english);
    if (!said) throw new Error(`The catalogs do not say “${english}”`);
    // A part filled in as the app runs (a count, a title) can be anything.
    const any = [...said].map((text) =>
      text
        .split(/\{\{[^}]*\}\}/)
        .map(escapeRegExp)
        .join(".*"),
    );
    return new RegExp(`^(?:${any.join("|")})${how === "starts" ? "" : "$"}`);
  };
}
