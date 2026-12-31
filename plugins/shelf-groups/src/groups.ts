/** The shelf divided by one thing known of its books: pure, so the order and the names can be told apart from the asking. */
import type { PluginShelfGroups } from "@read-aware/plugin-types";
import { tr } from "./strings";

/** One group a book is in: what it is, and its name for the reader. */
export type Membership = { id: string; label: string };

const comparing = (locale: string) => {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  return (a: Membership, b: Membership) => collator.compare(a.label, b.label);
};

export type GroupOrder = "name" | "most" | "newest";

/** Every group that holds a book, in the order asked for, and the books' groups. */
export function shelfGroups(
  books: ReadonlyMap<string, readonly Membership[]>,
  order: GroupOrder,
  locale: string,
): PluginShelfGroups {
  const groups = new Map<string, Membership & { count: number }>();
  for (const memberships of books.values())
    for (const { id, label } of memberships) {
      const group = groups.get(id);
      if (group) group.count++;
      else groups.set(id, { id, label, count: 1 });
    }
  const byName = comparing(locale);
  const sorted = [...groups.values()].sort((a, b) => {
    if (order === "most" && a.count !== b.count) return b.count - a.count;
    if (order === "newest") return Number(b.id) - Number(a.id);
    return byName(a, b);
  });
  return {
    groups: sorted.map(({ id, label }) => ({ id, label })),
    books: Object.fromEntries([...books].map(([bookId, memberships]) => [bookId, memberships.map(({ id }) => id)])),
  };
}

/** A name as a group: told apart by what it says, not by how it is spaced or cased. */
export function named(value: unknown): Membership[] {
  if (typeof value !== "string") return [];
  const label = value.replace(/\s+/g, " ").trim();
  return label ? [{ id: label.normalize("NFKC").toLowerCase(), label }] : [];
}

/** The language a book is in, whatever its region or script, by its name in the reader's own. */
export function languageOf(value: unknown, locale: string): Membership[] {
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const { language } = new Intl.Locale(value.trim().replace(/_/g, "-"));
    if (!language || language === "und") return [];
    const name = new Intl.DisplayNames([locale], { type: "language", fallback: "code" }).of(language) ?? language;
    return [{ id: language, label: name.charAt(0).toLocaleUpperCase(locale) + name.slice(1) }];
  } catch {
    // Not a language tag: some files name their language in words, or not at all.
    return [];
  }
}

/** Turkish says the ending with the last number spoken: 1990’lar (doksan), 2000’ler (bin). */
const turkishEnding = (decade: number) => ([10, 30, 40, 60, 90].includes(decade % 100) ? "lar" : "ler");

/** The decade a book was published in, by its year: `2008-04`, `1999`. */
export function decadeOf(value: unknown, locale: string): Membership[] {
  const year = typeof value === "string" ? Number(/^\d{4}/.exec(value)?.[0]) : Number.NaN;
  if (!year) return [];
  const decade = Math.floor(year / 10) * 10;
  return [
    { id: String(decade), label: tr(locale, "decadeName", { year: String(decade), suffix: turkishEnding(decade) }) },
  ];
}
