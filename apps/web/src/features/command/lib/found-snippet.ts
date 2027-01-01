import { foldCase } from "@read-aware/core";

/** How much of a text is kept ahead of the words that matched. */
const LEAD = 16;

/**
 * What a search found, a note, a message or a passage of a book, on one line, starting near what `query` matched: the
 * row cuts a long one short, and the words searched for must not be what is
 * cut. The text's own beginning is kept when the match is near it, or when
 * the match is of separate words, which name no one place.
 */
export function foundSnippet(text: string, query: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const at = foldCase(line).indexOf(foldCase(query.trim()));
  if (at <= LEAD * 1.5) return line;
  const from = at - LEAD;
  // From a word's start where the script has spaces to say so.
  const space = line.indexOf(" ", from);
  return `…${line.slice(space >= 0 && space < at ? space + 1 : from)}`;
}

/**
 * A message of a conversation as the words it shows: the signs Markdown is
 * written in are not what was said, and a row of the search draws none.
 */
export function messageWords(markdown: string): string {
  return (
    markdown
      .replace(/^ {0,3}(?:`{3,}|~{3,}).*$/gm, "")
      .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d{1,9}[.)])\s+/gm, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[\^[^\]]+\]/g, "")
      .replace(/(\*{1,3}|_{2,3}|~~|`+)(?=\S)([^\n]*?\S)\1/g, "$2")
      // A table's frame: its cells stay, a space apart.
      .replace(/^\s*\|?[\s:|-]*-{3,}[\s:|-]*$/gm, "")
      .replace(/\s*\|\s*/g, " ")
  );
}
