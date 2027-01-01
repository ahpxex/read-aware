/**
 * The Markdown models write, put right for the page before it is parsed. What
 * it changes is how a reply is set, never its words: copying a reply takes the
 * text as it was written, and a mark finds its words without regard to spaces.
 */

/** A line that is nothing but words in bold, with perhaps a colon after them. */
const BOLD_LINE = /^\*\*(?![\s*])((?:(?!\*\*).)*[^\s*])\*\*([:：]?)[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** Spaces between a full-width mark that ends words in bold and the Chinese, Japanese or Korean after them. */
const SPACE_AFTER_FULL_WIDTH =
  /(\*\*[^*\n]*[。！？；：，、）」』”]\*\*) +(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}“「『（《])/gu;

/**
 * - Models title the parts of an answer with a line in bold, hardly ever with
 *   `#`. Such a line becomes the heading it stands for, also where the text
 *   goes on in the very next line, which Markdown would run into it.
 * - A full-width mark has its own space: the one typed after it is dropped.
 *
 * A bold line counts once its line has ended. While a reply is written, words
 * in bold that open a paragraph are therefore never a heading for a moment,
 * and a last line in bold is a closing sentence, not the title of nothing.
 */
export function replyMarkdown(source: string): string {
  if (!source.includes("**")) return source;
  const lines = source.split("\n");
  let fence: string | null = null;
  return lines
    .map((line, index) => {
      const mark = FENCE.exec(line)?.[1];
      if (fence) {
        if (mark?.startsWith(fence) && line.trim() === mark) fence = null;
        return line;
      }
      if (mark) {
        fence = mark;
        return line;
      }
      const opensBlock = index === 0 || lines[index - 1]!.trim() === "";
      const title = opensBlock && index < lines.length - 1 ? BOLD_LINE.exec(line) : null;
      if (title) return `#### ${title[1]}${title[2]}`;
      return line.replace(SPACE_AFTER_FULL_WIDTH, "$1");
    })
    .join("\n");
}
