import { AppError, type AnnotationMutation } from "@read-aware/core";
import type { Annotation, Highlight, Observed } from "./annotation-types";
import { commitAnnotationMutations } from "./annotation-mutations";

export type NativeChange =
  | { op: "remove" }
  | { op: "updateNote"; body: string }
  | { op: "recolorHighlight"; color: Highlight["color"]; style?: Highlight["style"] };

/** Use the token that accompanied what the user SAW, never a fresh pre-save read. */
export function observedAnnotationMutation(annotation: Observed, change: NativeChange): AnnotationMutation {
  const condition = { annotationId: annotation.id, expectedRevision: annotation.revision };
  if (change.op === "remove") return { ...condition, op: "remove", kind: annotation.type };
  if (
    (change.op === "updateNote" && annotation.type !== "note") ||
    (change.op === "recolorHighlight" && annotation.type !== "highlight")
  ) {
    throw new AppError("annotations/invalid-input", "Annotation mutation kind mismatch");
  }
  return { ...condition, ...change };
}

/**
 * Change an annotation from what the user saw. Resolves with the annotation as
 * the store now holds it, which the next change starts from without waiting
 * for a new read; null once it is removed.
 */
export async function changeObservedAnnotation<T extends Annotation>(
  annotation: Observed<T>,
  change: NativeChange,
): Promise<Observed<T> | null> {
  const { changes } = await commitAnnotationMutations([observedAnnotationMutation(annotation, change)], "user");
  const revision = changes.find(({ annotationId }) => annotationId === annotation.id)?.revision;
  if (change.op === "remove" || !revision) return null;
  const changed =
    change.op === "updateNote"
      ? { content: change.body }
      : { color: change.color, ...(change.style ? { style: change.style } : {}) };
  // The mutation above went through only because the change fits the annotation's kind.
  return { ...annotation, ...changed, revision } as Observed<T>;
}
