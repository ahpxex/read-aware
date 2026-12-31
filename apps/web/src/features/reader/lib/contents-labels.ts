import type { PluginContentsEntry } from "@/features/plugins/runtime";
import type { TocEntry } from "./reader-types";

/**
 * The contents as plugins are asked about them: each entry with the stretch of
 * the book it covers together with everything under it, up to the next entry
 * at its own depth or further out. A chapter and its first section can start at
 * one place; the end is then the next entry that starts further along. Entries
 * side by side that do are parts of one file, whose own places in it are not
 * known: none of them is given the stretch that is all of theirs.
 */
export function pluginContentsEntries(entries: readonly TocEntry[]): PluginContentsEntry[] {
  const ends = new Array<number | undefined>(entries.length);
  const together = new Set<number>();
  /** The entries further on that could close an earlier one, the nearest last; each is further out than the one after it. */
  const open: number[] = [];
  for (let index = entries.length - 1; index >= 0; index--) {
    const { depth, fraction } = entries[index]!;
    if (fraction === undefined) continue;
    while (open.length && entries[open.at(-1)!]!.depth > depth) open.pop();
    const next = open.at(-1);
    const nextStart = next === undefined ? 1 : entries[next]!.fraction!;
    if (next !== undefined && entries[next]!.depth === depth && nextStart === fraction) together.add(index).add(next);
    ends[index] = next === undefined || nextStart > fraction ? nextStart : ends[next];
    open.push(index);
  }
  // What opens such a part begins where the part does, which is not known either.
  entries.forEach(({ depth, fraction }, index) => {
    const before = entries[index - 1];
    if (together.has(index - 1) && before!.depth < depth && before!.fraction === fraction) together.add(index);
  });
  return entries.map(({ id, label, depth, fraction }, index) => {
    const end = ends[index];
    return {
      id,
      label,
      depth,
      ...(fraction !== undefined && end !== undefined && end > fraction && !together.has(index)
        ? { start: fraction, end }
        : {}),
    };
  });
}

/** The words of every plugin beside one entry, in the order the plugins came. */
export function joinContentsLabels(answers: readonly Record<string, string>[]): ReadonlyMap<string, string> {
  const joined = new Map<string, string>();
  for (const answer of answers)
    for (const [id, words] of Object.entries(answer)) {
      const before = joined.get(id);
      joined.set(id, before ? `${before} · ${words}` : words);
    }
  return joined;
}
