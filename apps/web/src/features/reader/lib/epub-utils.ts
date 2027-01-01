import { decodeAddress } from "@foliate/escapes";
import type { TocNavItem, TocEntry } from "./reader-types";

export function normalizeHref(href: string) {
  return href.split("#")[0];
}

export function canonicalHref(href: string) {
  return decodeAddress(normalizeHref(href))
    .replace(/^(\.\.\/)+/, "")
    .replace(/^\/+/, "");
}

/** Whether two paths name one file: equal, or one ends with the other at a path segment. */
function samePath(left: string, right: string): boolean {
  return left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`);
}

export function hrefMatches(left: string, right: string) {
  return samePath(canonicalHref(left), canonicalHref(right));
}

/** Like canonicalHref, but keeps the fragment — chapters that share a spine
 *  file are distinguishable only by it. */
function canonicalHrefWithFragment(href: string) {
  return decodeAddress(href)
    .replace(/^(\.\.\/)+/, "")
    .replace(/^\/+/, "");
}

/** The first entry under each canonical href and under each of its trailing path-segment runs. */
type HrefIndex = { exact: Map<string, number>; tails: Map<string, number> };
/** The path-segment tails of a canonical href: "a/b/c.xhtml#x" → "b/c.xhtml#x", "c.xhtml#x". */
function hrefTails(href: string): string[] {
  const hash = href.indexOf("#");
  const path = hash < 0 ? href : href.slice(0, hash);
  const tails: string[] = [];
  for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) tails.push(href.slice(at + 1));
  return tails;
}
function indexHrefs(entries: readonly TocEntry[], canonical: (href: string) => string): HrefIndex {
  const exact = new Map<string, number>();
  const tails = new Map<string, number>();
  for (const [index, entry] of entries.entries()) {
    const href = canonical(entry.href);
    if (!exact.has(href)) exact.set(href, index);
    for (const tail of hrefTails(href)) if (!tails.has(tail)) tails.set(tail, index);
  }
  return { exact, tails };
}
/** An href's entry: the same href, an entry ending with it, or one it ends with, at path segments. */
function lookupHref({ exact, tails }: HrefIndex, href: string): number {
  const found = exact.get(href) ?? tails.get(href);
  if (found !== undefined) return found;
  for (const tail of hrefTails(href)) {
    const index = exact.get(tail);
    if (index !== undefined) return index;
  }
  return -1;
}
/**
 * Lookups over a TOC, built once per entries array: the reader asks on every
 * relocation, and a book can list tens of thousands of chapters.
 */
const tocIndexes = new WeakMap<readonly TocEntry[], { fragment: HrefIndex; file: HrefIndex }>();
function tocIndex(entries: readonly TocEntry[]) {
  let index = tocIndexes.get(entries);
  if (!index) {
    index = { fragment: indexHrefs(entries, canonicalHrefWithFragment), file: indexHrefs(entries, canonicalHref) };
    tocIndexes.set(entries, index);
  }
  return index;
}

export function findTocIndexForHref(entries: readonly TocEntry[], href: string | null) {
  if (!href) return -1;
  const index = tocIndex(entries);
  // Fragment-aware first: several TOC entries can point into one spine file
  // (Gutenberg books pack 2+ chapters per file), where the file-level match
  // below would always land on the file's first entry.
  const exact = lookupHref(index.fragment, canonicalHrefWithFragment(href));
  if (exact >= 0) return exact;
  return lookupHref(index.file, canonicalHref(href));
}

/** The title of the contents entry `href` points at, if there is one. */
export function tocLabelForHref(entries: readonly TocEntry[], href: string | null): string | undefined {
  const index = findTocIndexForHref(entries, href);
  return index >= 0 ? entries[index]?.label : undefined;
}

/** Native chapter keys and public chapter steps share TOC order, not source
 * section order. Repeated parent/child targets must not trap next-chapter. */
export function adjacentTocEntry(
  entries: readonly TocEntry[],
  href: string | null,
  direction: -1 | 1,
): TocEntry | undefined {
  const current = findTocIndexForHref(entries, href);
  if (current < 0) return direction === 1 ? entries[0] : entries.at(-1);
  const target = canonicalHrefWithFragment(entries[current].href);
  let index = current + direction;
  while (entries[index] && canonicalHrefWithFragment(entries[index].href) === target) index += direction;
  return entries[index];
}

/**
 * The navigable TOC entries in reading order. `depth` is the nesting among
 * those entries alone, so a flat run of depths encodes the tree (see
 * `buildTocOutline`): an entry's children are the deeper entries that follow it.
 */
/** Flattened per source TOC: chapter keys ask for adjacent entries on every press. */
const flattened = new WeakMap<readonly TocNavItem[], readonly TocEntry[]>();
export function flattenTocOnce(items: readonly TocNavItem[]): readonly TocEntry[] {
  let entries = flattened.get(items);
  if (!entries) flattened.set(items, (entries = flattenToc(items as TocNavItem[])));
  return entries;
}

export function flattenToc(items: TocNavItem[]): TocEntry[] {
  const flattened: Omit<TocEntry, "spineIndex">[] = [];

  const walk = (list: TocNavItem[], depth: number) => {
    for (const item of list) {
      if (item.href) {
        flattened.push({
          id: String(item.id ?? `${item.href}-${depth}`),
          href: item.href,
          label: item.label?.trim() || "Untitled chapter",
          depth,
        });
      }
      // A grouping label without a target has no row of its own, so its
      // children take its level (as in foliate's chapter map) rather than
      // nesting under — and folding away with — whichever entry precedes them.
      if (item.subitems?.length) walk(item.subitems, item.href ? depth + 1 : depth);
    }
  };
  walk(items, 0);

  return flattened.map((item, spineIndex) => ({ ...item, spineIndex }));
}
