/**
 * Markdown (.md) documents as a converted HTML body: GitHub-flavored
 * Markdown rendered by `marked`, with a YAML front matter block's `title`,
 * `author` and `lang`/`language` read as the document's metadata.
 *
 * Images a Markdown file names by relative path live beside it on the
 * author's disk, not in the library; they stay unresolved, as in a lone HTML
 * file. Raw HTML in the source is sanitized with every other section.
 */
import { Marked, type Token, type TokenizerAndRendererExtension } from "marked";
import { inferBookLanguage } from "./book-language";
import { decodeTextBook } from "@read-aware/core";
import { noteHtml, noteReferenceHtml, type ConvertedDocument } from "./document-book";
import { DOCUMENT_STYLE } from "./document-markup";

/** A footnote definition's continuation lines are indented; a blank line between them keeps the note going. */
const FOOTNOTE_DEFINITION = /^\[\^([^\]\s]+)\]:[ \t]*([^\n]*(?:\n(?:[ \t]+[^\n]*|[ \t]*(?=\n[ \t]+\S)))*)(?:\n|$)/;
const FOOTNOTE_REFERENCE = /^\[\^([^\]\s]+)\]/;

/**
 * A renderer for one document. GitHub-style footnotes (`[^id]` and their
 * `[^id]: text` definitions) are gathered into notes like every other
 * converted document's, numbered in order of first reference.
 */
function documentRenderer() {
  const definitions = new Map<string, Token[]>();
  const order: string[] = [];
  const noteId = (id: string) => `footnote-${id}`;
  const extensions: TokenizerAndRendererExtension[] = [
    {
      name: "footnoteDefinition",
      level: "block",
      start: (src) => /^\[\^[^\]\s]+\]:/m.exec(src)?.index,
      tokenizer(src) {
        const match = FOOTNOTE_DEFINITION.exec(src);
        if (!match) return undefined;
        const body = match[2]!.replace(/^(?: {1,4}|\t)/gm, "");
        if (!definitions.has(match[1]!)) definitions.set(match[1]!, this.lexer.blockTokens(body, []));
        return { type: "footnoteDefinition", raw: match[0] };
      },
      renderer: () => "",
    },
    {
      name: "footnoteReference",
      level: "inline",
      start: (src) => {
        const index = src.indexOf("[^");
        return index < 0 ? undefined : index;
      },
      tokenizer(src) {
        const match = FOOTNOTE_REFERENCE.exec(src);
        return match ? { type: "footnoteReference", raw: match[0], id: match[1]! } : undefined;
      },
      renderer(token) {
        const id = String(token.id);
        // A reference without a definition stays the text it was.
        if (!definitions.has(id)) return token.raw;
        if (!order.includes(id)) order.push(id);
        return noteReferenceHtml(noteId(id), String(order.indexOf(id) + 1));
      },
    },
  ];
  const markdown = new Marked({ gfm: true, breaks: false, async: false, extensions });
  return {
    body: (source: string) => markdown.parse(source) as string,
    notes: () => {
      let html = "";
      // Rendering a note can reference further notes: the order grows while it is walked.
      for (let index = 0; index < order.length; index++) {
        const id = order[index]!;
        html += noteHtml(noteId(id), "footnote", String(index + 1), markdown.parser(definitions.get(id)!));
      }
      return html;
    },
  };
}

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
  const renderer = documentRenderer();
  const bodyHtml = renderer.body(body);
  return {
    title: matter.title,
    author: matter.author,
    language: matter.language || inferBookLanguage(body) || "und",
    bodyHtml,
    notesHtml: renderer.notes(),
    style: DOCUMENT_STYLE,
  };
}
