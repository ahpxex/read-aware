/**
 * AnnotationsPort — a thin adapter over the shared domain layer (origin
 * "agent"). Reads return the canonical AnnotationItem union unchanged,
 * asks recorded by earlier versions included.
 */
import type { AnnotationsPort } from "@read-aware/agent";
import { createAnnotationsDomain } from "@/domain/annotations";

export function createAnnotationsPort(): AnnotationsPort {
  const annotations = createAnnotationsDomain("agent");
  return {
    inspectAnnotation: (id) => annotations.queries.inspect(id),
    applyChanges: (changes, signal) => annotations.commands.applyChanges(changes, signal),
    pageAnnotations: (input) => annotations.queries.page(input),
    getAnnotation: (id) => annotations.queries.get(id),
    createHighlight: async ({ bookId, text, anchor, chapter, color, style, range }, signal) =>
      annotations.commands.createHighlight(
        {
          bookId: String(bookId),
          text,
          range,
          anchor: anchor ?? null,
          chapterHref: chapter ?? null,
          color,
          style,
        },
        signal,
      ),
    createNote: async ({ bookId, body, quotedText, anchor, chapter, range }, signal) =>
      annotations.commands.createNote(
        {
          bookId: String(bookId),
          body,
          range,
          quotedText,
          anchor: anchor ?? null,
          chapterHref: chapter ?? null,
        },
        signal,
      ),
  };
}
