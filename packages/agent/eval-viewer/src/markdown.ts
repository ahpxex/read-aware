import DOMPurify from "dompurify";
import { marked } from "marked";

/**
 * A model answer as HTML. Answers quote fixture text, and fixture books are
 * third-party files, so marked's output is sanitized before it reaches the DOM:
 * a book's HTML payload must not ride book → answer → artifact → viewer.
 */
export function renderMarkdown(value: string, empty: string): string {
  return DOMPurify.sanitize(marked.parse(value || empty, { async: false }));
}
