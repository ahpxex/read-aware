import { foldForSearch } from "@read-aware/core";
import { GROUP_ORDER, type CommandGroupKey, type CommandItem, type CommandKind } from "./build-commands";

/** Books shown under an empty query (most-recent first); the rest on demand. */
const EMPTY_BOOK_LIMIT = 5;
/** The same on a phone, where they stand in for the commands. */
const EMPTY_BOOK_LIMIT_CONTENT_FIRST = 10;
/** Most matches of a kind: a large library, or a word many settings have, can't flood the list. */
const MATCH_LIMIT: Partial<Record<CommandKind, number>> = { book: 30, setting: 8 };

/** What the reader's own library holds, in the order a phone lists it. */
const CONTENT_ORDER: readonly CommandGroupKey[] = ["books", "collections", "notes", "bookmarks", "chats", "texts"];
/** A score that is a real match: the words are there, not just their letters in order. */
const WORD_MATCH = 30;
/** A setting called so: what the library holds and the commands called so come before it. */
const SETTING_MATCH = 40;

export type CommandGroup = { group: CommandGroupKey; items: CommandItem[] };

function isSubsequence(needle: string, hay: string): boolean {
  let i = 0;
  for (let j = 0; j < hay.length && i < needle.length; j += 1) {
    if (hay[j] === needle[i]) i += 1;
  }
  return i === needle.length;
}

/**
 * Higher is better; null means no match. Prefix > substring > field > fuzzy.
 * Letters that are only there in order count in the title alone: a line of
 * keywords is long enough to hold those of almost any word.
 */
function score(item: CommandItem, q: string): number | null {
  // A search of its own found it, in words the title may cut off.
  if (item.kind === "found") return WORD_MATCH;
  const title = foldForSearch(item.title);
  const idx = title.indexOf(q);
  // Settings are many, and each names its page: the setting's own names are what is looked for.
  if (item.kind === "setting") {
    if (idx >= 0) return SETTING_MATCH - Math.min(idx, 50) * 0.1;
    return foldForSearch(item.keywords ?? "").includes(q) ? WORD_MATCH : null;
  }
  if (idx === 0) return 100 - title.length * 0.01;
  if (idx > 0) return 60 - idx * 0.1;
  const hay = foldForSearch(`${title} ${item.subtitle ?? ""} ${item.keywords ?? ""} ${item.group}`);
  if (hay.includes(q)) return WORD_MATCH;
  if (isSubsequence(q, title)) return 10;
  return null;
}

function bucket(
  items: CommandItem[],
  orderByScore: Map<CommandGroupKey, number> | null,
  contentFirst: boolean,
): CommandGroup[] {
  const groups = new Map<CommandGroupKey, CommandItem[]>();
  for (const item of items) {
    const list = groups.get(item.group) ?? [];
    list.push(item);
    groups.set(item.group, list);
  }
  const result: CommandGroup[] = [...groups.entries()].map(([group, groupItems]) => ({
    group,
    items: groupItems,
  }));
  if (orderByScore) {
    // Query active: surface the section with the strongest match first.
    // A phone lists what is in the library ahead of any command that matches.
    const lead = (group: CommandGroupKey) => {
      const content = contentFirst && (orderByScore.get(group) ?? 0) >= WORD_MATCH ? CONTENT_ORDER.indexOf(group) : -1;
      if (content !== -1) return content;
      // What plugins keep for the reader comes after what the library holds.
      return contentFirst && group.startsWith("found:") ? CONTENT_ORDER.length : CONTENT_ORDER.length + 1;
    };
    result.sort(
      (a, b) => lead(a.group) - lead(b.group) || (orderByScore.get(b.group) ?? 0) - (orderByScore.get(a.group) ?? 0),
    );
  } else {
    const order: readonly string[] = contentFirst ? CONTENT_ORDER : GROUP_ORDER;
    const rank = (group: string) => {
      const i = order.indexOf(group);
      return i === -1 ? order.length : i;
    };
    result.sort((a, b) => rank(a.group) - rank(b.group));
  }
  return result;
}

/**
 * Filter + group items for the current query. With no query, sections follow the
 * fixed `GROUP_ORDER`, books are limited to the most recent few, and the
 * settings wait to be asked for. With a query,
 * items are scored, sections are ordered by their best match, and the kinds there
 * are many of are capped.
 *
 * `contentFirst` is the phone's search, opened by a magnifier rather than a
 * command key: with no query it offers the books last read and the
 * collections, and the commands only to a library with neither; with one, what
 * matches in the library comes ahead of the commands that match.
 */
export function filterCommands(
  items: CommandItem[],
  rawQuery: string,
  { contentFirst = false }: { contentFirst?: boolean } = {},
): CommandGroup[] {
  const q = foldForSearch(rawQuery.trim());

  if (!q) {
    const content = contentFirst ? items.filter((item) => item.kind !== "action" && item.kind !== "setting") : [];
    const limit = contentFirst ? EMPTY_BOOK_LIMIT_CONTENT_FIRST : EMPTY_BOOK_LIMIT;
    let books = 0;
    const visible = (content.length ? content : items).filter((item) => {
      if (item.kind === "setting") return false;
      if (item.kind !== "book") return true;
      books += 1;
      return books <= limit;
    });
    return bucket(visible, null, contentFirst);
  }

  const scored = items
    .map((item) => ({ item, value: score(item, q) }))
    .filter((entry): entry is { item: CommandItem; value: number } => entry.value !== null)
    .sort((a, b) => b.value - a.value);

  const bestByGroup = new Map<CommandGroupKey, number>();
  const counts = new Map<CommandKind, number>();
  const visible: CommandItem[] = [];
  for (const { item, value } of scored) {
    const count = (counts.get(item.kind) ?? 0) + 1;
    counts.set(item.kind, count);
    if (count > (MATCH_LIMIT[item.kind] ?? Infinity)) continue;
    visible.push(item);
    if (!bestByGroup.has(item.group)) bestByGroup.set(item.group, value);
  }

  return bucket(visible, bestByGroup, contentFirst);
}
