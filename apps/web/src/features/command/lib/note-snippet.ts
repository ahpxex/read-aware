import { foldCase } from "@read-aware/core";

/** How much of a mark's text is kept ahead of the words that matched. */
const LEAD = 16;

/**
 * A highlight or note on one line, starting near what `query` matched: the
 * row cuts a long one short, and the words searched for must not be what is
 * cut. The text's own beginning is kept when the match is near it, or when
 * the match is of separate words, which name no one place.
 */
export function noteSnippet(text: string, query: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const at = foldCase(line).indexOf(foldCase(query.trim()));
  if (at <= LEAD * 1.5) return line;
  const from = at - LEAD;
  // From a word's start where the script has spaces to say so.
  const space = line.indexOf(" ", from);
  return `…${line.slice(space >= 0 && space < at ? space + 1 : from)}`;
}
