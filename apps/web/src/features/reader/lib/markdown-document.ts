/**
 * Markdown (.md) documents as a converted HTML body: GitHub-flavored
 * Markdown rendered by `marked`, with a YAML front matter block's `title`,
 * `author` and `lang`/`language` read as the document's metadata.
 *
 * Images a Markdown file names by relative path live beside it on the
 * author's disk, not in the library; they stay unresolved, as in a lone HTML
 * file. Raw HTML in the source is sanitized with every other section.
 */
import { Marked } from "marked";
import { inferBookLanguage } from "./book-language";
import { decodeTextBook } from "./decode-text";
import type { ConvertedDocument } from "./document-book";
import { DOCUMENT_STYLE } from "./document-markup";

/** One renderer per module: options must not leak between callers of the shared `marked` instance. */
const markdown = new Marked({ gfm: true, breaks: false, async: false });

export type FrontMatter = { title?: string; author?: string; language?: string };

/** Split a leading `---` YAML block from the body; only flat scalar (or first-of-list) keys are read. */
export function splitFrontMatter(text: string): { matter: FrontMatter; body: string } {
  const match = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { matter: {}, body: text };
  const values = new Map<string, string>();
  const lines = match[1]!.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(lines[index]!);
    if (!line) continue;
    const key = line[1]!.toLowerCase();
    let value = line[2]!.trim();
    if (!value) {
      // A block list (`author:\n  - Name`) contributes its first entry.
      const item = /^\s+-\s+(.*)$/.exec(lines[index + 1] ?? "");
      value = item?.[1]?.trim() ?? "";
    } else if (value.startsWith("[")) {
      value =
        value
          .slice(1, value.endsWith("]") ? -1 : undefined)
          .split(",")[0]
          ?.trim() ?? "";
    }
    if (value) values.set(key, unquote(value));
  }
  return {
    matter: {
      title: values.get("title"),
      author: values.get("author") ?? values.get("authors") ?? values.get("creator"),
      language: values.get("lang") ?? values.get("language"),
    },
    body: text.slice(match[0].length),
  };
}

const unquote = (value: string) =>
  (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))
    ? value.slice(1, -1).trim()
    : value;

export function convertMarkdown(bytes: Uint8Array): ConvertedDocument {
  const text = decodeTextBook(bytes);
  const { matter, body } = splitFrontMatter(text);
  const bodyHtml = markdown.parse(body) as string;
  return {
    title: matter.title,
    author: matter.author,
    language: matter.language || inferBookLanguage(body) || "und",
    bodyHtml,
    style: DOCUMENT_STYLE,
  };
}
