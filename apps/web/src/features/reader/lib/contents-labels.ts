import type { PluginContentsEntry } from "@/features/plugins/runtime";
import type { TocEntry } from "./reader-types";

/**
 * The contents as plugins are asked about them: each entry with the stretch of
 * the book it covers together with everything under it, up to the next entry
 * at its own depth or further out. Several entries can start at one place; the
 * end is then the next one that starts further along.
 */
export function pluginContentsEntries(entries: readonly TocEntry[]): PluginContentsEntry[] {
  const ends = new Array<number | undefined>(entries.length);
  /** The entries further on that could close an earlier one, the nearest last; each is further out than the one after it. */
  const open: number[] = [];
  for (let index = entries.length - 1; index >= 0; index--) {
    const { depth, fraction } = entries[index]!;
    if (fraction === undefined) continue;
    while (open.length && entries[open.at(-1)!]!.depth > depth) open.pop();
    const next = open.at(-1);
    const nextStart = next === undefined ? 1 : entries[next]!.fraction!;
    ends[index] = next === undefined || nextStart > fraction ? nextStart : ends[next];
    open.push(index);
  }
  return entries.map(({ id, label, depth, fraction }, index) => {
    const end = ends[index];
    return {
      id,
      label,
      depth,
      ...(fraction !== undefined && end !== undefined && end > fraction ? { start: fraction, end } : {}),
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
