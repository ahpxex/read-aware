import type { PluginDictionaryEntry } from "@read-aware/plugin-types";
import { tr } from "./strings";

/** Term + explanation language, lowercased: the saved-word dedupe identity. */
export function idFor(term: string, language: string): string {
  return `${language} ${term.trim().toLowerCase()}`;
}

/** One line: the gist, or the first sense with its part of speech before it. */
export function definitionOf(entry: PluginDictionaryEntry): string {
  if (entry.gist) return entry.gist;
  const first = entry.senses?.[0];
  if (!first) return entry.contextualMeaning ?? "";
  return first.partOfSpeech ? `(${first.partOfSpeech}) ${first.definition}` : first.definition;
}

/** Text to compare or search: the İ, I, ı and i of Turkish are one letter, so "istanbul" finds "İstanbul". */
export const foldCase = (text: string) => text.replace(/[Iİı]/g, "i").toLowerCase();

/** The passage a word was saved from, unless it is only the word itself. */
export function passageOf(term: string, context: string | undefined): string | undefined {
  return context && foldCase(context.trim()) !== foldCase(term.trim()) ? context.trim() : undefined;
}

export function formatDate(iso: string, locale: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString(locale, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
}

export function definitionForExport(entry: PluginDictionaryEntry, locale: string): string {
  return (entry.senses ?? [])
    .map((sense) =>
      [
        sense.partOfSpeech ? `${sense.partOfSpeech}: ${sense.definition}` : sense.definition,
        ...(sense.examples ?? []).map((example) => tr(locale, "example", { text: example })),
      ].join("\n"),
    )
    .join("\n\n");
}

export function csvCell(value: string | number | null | undefined): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

export function localDateStamp(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
