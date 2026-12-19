/** A stretch of text and the emphasis it was written with. */
export type EmphasisRun = { text: string; emphasis?: "strong" | "em" };

/**
 * Inline emphasis only: the model salts dictionary prose (especially etymology
 * and word forms) with `*italic*` / `**bold**` (or `_italic_`). Left as plain
 * text the asterisks leak on screen; this splits the text into runs that render
 * that emphasis, without pulling the full block-Markdown pipeline into an
 * editorial one-liner. A marker without its partner stays literal.
 */
export function inlineEmphasisRuns(text: string): EmphasisRun[] {
  const runs: EmphasisRun[] = [];
  const pattern = /\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) runs.push({ text: text.slice(last, match.index) });
    if (match[1] != null) runs.push({ text: match[1], emphasis: "strong" });
    else runs.push({ text: match[2] ?? match[3]!, emphasis: "em" });
    last = pattern.lastIndex;
  }
  if (last < text.length) runs.push({ text: text.slice(last) });
  return runs;
}
