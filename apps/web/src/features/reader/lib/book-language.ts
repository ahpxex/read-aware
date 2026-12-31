import type { FoliateBook } from "./foliate-engine";
import { createLogger } from "@/platform/logger";

const log = createLogger("book-language");

/** Regional editions share a font: en-US/en-GB -> en, zh-Hans/zh-Hant -> zh. */
export function normalizeBookLanguage(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim() || value.length > 80) return null;
  try {
    const language = new Intl.Locale(value.trim().replaceAll("_", "-")).language;
    return ["und", "mul", "zxx"].includes(language) ? null : language;
  } catch {
    return null; // Missing/malformed publisher metadata is not a reader failure.
  }
}

const ALPHABETIC_SCRIPTS: ReadonlySet<string> = new Set(["Latn", "Cyrl", "Grek"]);

/** The language tag the document declares where `node` stands. */
export function declaredLanguage(node: Node): string | undefined {
  for (let at = node.nodeType === 1 ? (node as Element) : node.parentElement; at; at = at.parentElement) {
    const declared = at.getAttribute("lang") || at.getAttributeNS("http://www.w3.org/XML/1998/namespace", "lang");
    if (declared) return declared;
  }
  return undefined;
}

/**
 * Whether a language is written in an alphabet of the Latin kind. Its small
 * letters leave white above and below them on every line, so its lines stand
 * closer than those of a script whose characters fill the whole line (Chinese)
 * or reach far out of it (Arabic, Thai).
 */
export function isAlphabeticLanguage(value: unknown): boolean {
  if (typeof value !== "string" || !normalizeBookLanguage(value)) return false;
  const script = new Intl.Locale(value.trim().replaceAll("_", "-")).maximize().script;
  return script !== undefined && ALPHABETIC_SCRIPTS.has(script);
}

/**
 * The same of a passage, or null when it is too short to tell. A few words
 * quoted from another script do not change what a page is written in.
 */
export function isAlphabeticText(text: string): boolean | null {
  const letters = text.match(/\p{Letter}/gu)?.length ?? 0;
  if (letters < 20) return null;
  const alphabetic = text.match(/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]/gu)?.length ?? 0;
  return alphabetic > letters * 0.9;
}

/** Only infer scripts that distinguish these languages; Latin alone is not English. */
export function inferBookLanguage(text: string): string | null {
  const sample = text.slice(0, 4096);
  const letters = sample.match(/\p{Letter}/gu)?.length ?? 0;
  if (letters < 20) return null;
  if ((sample.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0) > letters * 0.05) return "ja";
  if ((sample.match(/\p{Script=Hangul}/gu)?.length ?? 0) > letters * 0.1) return "ko";
  if ((sample.match(/\p{Script=Han}/gu)?.length ?? 0) > letters * 0.5) return "zh";
  return null;
}

/** Metadata first; a bounded source-document fallback never follows individual passages. */
export async function detectBookLanguage(book: FoliateBook): Promise<string> {
  for (const value of [book.metadata?.language].flat()) {
    const language = normalizeBookLanguage(value);
    if (language) return language;
  }
  let sample = "";
  for (const section of book.sections
    .filter((section) => section.linear !== "no" && section.createDocument)
    .slice(0, 3)) {
    try {
      const doc = await section.createDocument!();
      const language = normalizeBookLanguage(doc.documentElement.lang || doc.documentElement.getAttribute("xml:lang"));
      if (language) return language;
      sample += ` ${doc.body?.textContent ?? doc.documentElement.textContent ?? ""}`.slice(0, 4096 - sample.length);
      if (sample.length >= 4096) break;
    } catch (error) {
      log.warn("Could not read a language sample", error);
    }
  }
  return inferBookLanguage(sample) ?? "und";
}

const languages = new WeakMap<FoliateBook, Promise<string>>();

/**
 * The book's language, worked out once per parsed book: without publisher
 * metadata it reads sample documents, and the same parsed book is opened
 * again for every layout switch and every reopening.
 */
export function bookLanguage(book: FoliateBook): Promise<string> {
  let language = languages.get(book);
  if (!language) {
    language = detectBookLanguage(book);
    languages.set(book, language);
  }
  return language;
}
