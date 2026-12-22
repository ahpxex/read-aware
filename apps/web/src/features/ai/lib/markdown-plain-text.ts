import { fromMarkdown } from "mdast-util-from-markdown";

/** The parts of a Markdown syntax tree this reads. */
type MarkdownNode = { type: string; value?: string; alt?: string | null; children?: MarkdownNode[] };

/** Nodes that end a run of text: what follows them reads as a new phrase. */
const BLOCKS = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "list",
  "listItem",
  "code",
  "table",
  "tableRow",
  "tableCell",
  "thematicBreak",
  "break",
]);

/**
 * A reply's words without its Markdown, on one line: for a summary that shows
 * a few lines of an answer where its formatting has no room (a notes list
 * row). Parsed, not pattern-matched, so emphasis, links and code read as the
 * words they mark up; HTML tags are dropped, keeping the words between them,
 * and an image reads as its alt text.
 */
export function markdownPlainText(markdown: string): string {
  const parts: string[] = [];
  const walk = (node: MarkdownNode) => {
    if (node.type === "text" || node.type === "inlineCode" || node.type === "code") parts.push(node.value ?? "");
    else if (node.type === "image") parts.push(node.alt ?? "");
    for (const child of node.children ?? []) walk(child);
    if (BLOCKS.has(node.type)) parts.push(" ");
  };
  walk(fromMarkdown(markdown) as MarkdownNode);
  return parts.join("").replace(/\s+/gu, " ").trim();
}
