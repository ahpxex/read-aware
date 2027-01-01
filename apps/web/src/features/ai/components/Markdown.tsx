import { useMemo } from "react";
import { defaultRehypePlugins, Streamdown, type PluginConfig } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { cn } from "@read-aware/ui/cn";
import { MARKDOWN_REPLY_CLASS } from "../lib/markdown-fragment";
import { rehypeAnswerMarks, type DrawnAnswerMark } from "../lib/answer-mark-anchor";
import { rehypeQuotationMarks } from "../lib/quotation-marks";
import { replyMarkdown } from "../lib/reply-markdown";
import { MarkdownLink } from "./MarkdownLink";

const components = {
  a: MarkdownLink,
  img: ({ alt }: { alt?: string }) => (alt ? <span>{alt}</span> : null),
};
// CJK-aware parsing: a bare URL ends at full-width punctuation (`（官网：https://a.b/）`
// would otherwise link `https://a.b/）`), and emphasis works next to CJK text.
const plugins: PluginConfig = { cjk };
// Ours come after sanitizing, which would drop the class they set.
const replyRehypePlugins = [...Object.values(defaultRehypePlugins), rehypeQuotationMarks];

/**
 * Renders assistant replies as Markdown via Streamdown (handles partial/unclosed
 * Markdown mid-stream out of the box). Kept deliberately quiet for the reader's
 * editorial surface: no copy/download chrome, no code line numbers. Streamdown's
 * shadcn-style color utilities are remapped onto our palette in `index.css`, so
 * it inherits the paper theme and dark mode automatically.
 */
export function Markdown({
  children,
  variant = "reply",
  settled = false,
  marks,
  className,
}: {
  children: string;
  /** `thought`: the model's reasoning — smaller, muted, in the interface's sans.
   *  `note`: an answer in a passage's note card, in the card's sans. */
  variant?: "reply" | "thought" | "note";
  /**
   * The text is complete (a saved reply): it renders in one pass rather than
   * block by block as a stream does, so a mark can cross its paragraphs.
   */
  settled?: boolean;
  /** The reader's marks on this reply, drawn where their words are found. */
  marks?: readonly DrawnAnswerMark[];
  className?: string;
}) {
  const source = useMemo(() => replyMarkdown(children), [children]);
  const rehypePlugins = useMemo(
    () => (marks?.length ? [...replyRehypePlugins, [rehypeAnswerMarks, { marks }]] : replyRehypePlugins),
    [marks],
  );
  // Streamdown keeps each block (a paragraph, a list item) for as long as its
  // place in the source stays put, whatever plugins change around it: a mark
  // added to words already shown would never be drawn. The marks are part of
  // the rendering's identity, so a change to them renders the text anew.
  const marking = marks?.map((mark) => `${mark.id}:${mark.color}:${mark.style}`).join(",") ?? "";
  return (
    <Streamdown
      key={marking}
      mode={settled ? "static" : "streaming"}
      controls={false}
      lineNumbers={false}
      plugins={plugins}
      // Model-written HTML ids and names stay clobber-prefixed (markdown-fragment);
      // marks are drawn after sanitizing, which would otherwise drop them.
      rehypePlugins={rehypePlugins as typeof replyRehypePlugins}
      // Links confirm before leaving the app and footnotes jump within the
      // reply (MarkdownLink). Retrieved images use source-backed reference
      // cards; prose must not invent remote image requests (even mid-stream).
      components={components}
      className={cn(
        MARKDOWN_REPLY_CLASS,
        variant === "thought" && "ra-chat-thought",
        variant === "note" && "ra-chat-note",
        className,
      )}
    >
      {source}
    </Streamdown>
  );
}
