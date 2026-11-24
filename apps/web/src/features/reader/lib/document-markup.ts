/**
 * Markup shared by the word-processor converters (DOCX, ODT, RTF): character
 * formatting runs folded into the fewest elements, link targets admitted to a
 * book, and the stylesheet the converted documents read with.
 */
import { escapeHtml } from "./section-document";

export type InlineFormat = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  superscript?: boolean;
  subscript?: boolean;
  smallCaps?: boolean;
  /** A link target already admitted by `safeHref` or an in-document `#id`. */
  href?: string;
};

/** Converted text with the formatting it carries; a null format is markup emitted as is. */
export type InlineSegment = { html: string; format: InlineFormat | null };

const formatKey = (format: InlineFormat | null) =>
  format === null
    ? null
    : [
        format.href ?? "",
        format.bold ? "b" : "",
        format.italic ? "i" : "",
        format.underline ? "u" : "",
        format.strike ? "s" : "",
        format.superscript ? "^" : "",
        format.subscript ? "_" : "",
        format.smallCaps ? "c" : "",
      ].join("|");

/** Adjacent segments with the same formatting share one set of elements. */
export function renderInline(segments: readonly InlineSegment[]): string {
  let html = "";
  let index = 0;
  while (index < segments.length) {
    const segment = segments[index]!;
    if (segment.format === null) {
      html += segment.html;
      index++;
      continue;
    }
    const key = formatKey(segment.format);
    let text = "";
    while (index < segments.length && formatKey(segments[index]!.format) === key) {
      text += segments[index]!.html;
      index++;
    }
    html += wrap(text, segment.format);
  }
  return html;
}

function wrap(html: string, format: InlineFormat): string {
  if (!html) return html;
  let out = html;
  if (format.smallCaps) out = `<span style="font-variant: small-caps">${out}</span>`;
  if (format.subscript) out = `<sub>${out}</sub>`;
  if (format.superscript) out = `<sup>${out}</sup>`;
  if (format.strike) out = `<s>${out}</s>`;
  // A link is underlined by the reader already.
  if (format.underline && !format.href) out = `<u>${out}</u>`;
  if (format.italic) out = `<em>${out}</em>`;
  if (format.bold) out = `<strong>${out}</strong>`;
  if (format.href) out = `<a href="${escapeHtml(format.href)}">${out}</a>`;
  return out;
}

/** External link targets a book may carry: web and mail addresses only. */
export function safeHref(url: string | null | undefined): string | undefined {
  const trimmed = url?.trim();
  if (!trimmed) return undefined;
  return /^(https?:|mailto:)/i.test(trimmed) ? trimmed : undefined;
}

/** An author's bookmark name as an element id; whitespace is the one character ids cannot hold. */
export const anchorId = (name: string) => name.trim().replace(/\s+/g, "_");

export type Alignment = "center" | "right" | "justify" | null;

export function paragraphHtml(tag: string, inner: string, alignment: Alignment, className?: string): string {
  const style = alignment === "center" || alignment === "right" ? ` style="text-align: ${alignment}"` : "";
  const classes = className ? ` class="${className}"` : "";
  return `<${tag}${classes}${style}>${inner}</${tag}>`;
}

/** Whether converted inline markup shows anything: text, an image, or a break that separates lines. */
export const hasVisibleContent = (html: string) =>
  /<img\b/i.test(html) || html.replace(/<[^>]*>/g, "").replace(/&nbsp;|\s/g, "") !== "";

/**
 * Readable defaults for converted documents. The reader's own typography still
 * governs the text; these only give tables, images and notes a sensible shape.
 */
export const DOCUMENT_STYLE = [
  "img { max-width: 100%; height: auto; }",
  "table { border-collapse: collapse; margin: 1em 0; }",
  "td, th { border: 1px solid rgba(128, 128, 128, 0.5); padding: 0.25em 0.5em; vertical-align: top; }",
  "blockquote { margin: 1em 2em; }",
  ".textbox { border-left: 2px solid rgba(128, 128, 128, 0.5); padding-left: 1em; margin: 1em 0; }",
  ".subtitle { font-style: italic; }",
  ".note-label { font-weight: bold; margin: 0; }",
].join("\n");
