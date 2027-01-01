import type { AgentTool } from "@earendil-works/pi-agent-core";
import { AppError, clipText, validateAnnotationMutations, type AnnotationMutation } from "@read-aware/core";
import type { AnnotationItem, RuntimeDeps } from "../ports";
import { threadScopeKey, type ThreadScope } from "../thread-scope";
import { requestUserInteraction } from "./user-interaction";
import { textResult } from "./tool-result";
import { arr, lit, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";

/** The reader's own words name what is deleted; an id means nothing to them. */
function annotationSubject(annotation: AnnotationItem): string {
  return clipText(annotation.kind === "note" ? annotation.body : annotation.text, 80) || annotation.kind;
}

/** A removal names its mark only: the tool reads the rest, and the reader sees it before it goes. */
type RequestedChange = Exclude<AnnotationMutation, { op: "remove" }> | { op: "remove"; annotationId: string };

const condition = { annotationId: str(), expectedRevision: str() };
export function buildAnnotationBatchTool(scope: ThreadScope, deps: RuntimeDeps): AgentTool {
  return {
    name: "apply_annotation_changes",
    label: "Change annotations",
    description:
      "Change 1..100 distinct existing annotations, all of them or none: edit note bodies, recolor or restyle highlights, remove notes, highlights or questions. An edit needs the revision from get_annotations(annotationId); a removal needs only the id, and the host asks the reader once for all of them. On a conflict re-read and reconsider; never blindly retry with fresh revisions. A lost response is not proof that nothing changed: read the items first.",
    parameters: obj({
      changes: arr(
        union([
          obj({ ...condition, op: lit("updateNote"), body: str({ maxLength: 100_000 }) }),
          obj({
            ...condition,
            op: lit("recolorHighlight"),
            color: oneOf(["yellow", "green", "blue", "pink"]),
            style: opt(oneOf(["highlight", "underline"])),
          }),
          obj({ annotationId: str(), op: lit("remove") }),
        ]),
        { minItems: 1, maxItems: 100 },
      ),
    }),
    executionMode: "sequential",
    execute: async (toolCallId, params, signal, onUpdate) => {
      const requested = (params as { changes: RequestedChange[] }).changes;
      const changes: AnnotationMutation[] = [];
      const subjects: string[] = [];
      for (const change of requested) {
        const snapshot = await deps.annotations.inspectAnnotation(change.annotationId);
        if (!snapshot) throw new AppError("annotations/not-found", "Annotation no longer exists");
        if (change.op === "remove") {
          // The reader approves what the card shows, so what it shows is the version that goes.
          const { annotation, revision } = snapshot;
          changes.push({ ...change, kind: annotation.kind, expectedRevision: revision });
          subjects.push(annotationSubject(annotation));
          continue;
        }
        if (snapshot.revision !== change.expectedRevision)
          throw new AppError("annotations/conflict", "Annotation changed since it was read");
        changes.push(change);
      }
      validateAnnotationMutations(changes);
      let details;
      if (subjects.length) {
        const interaction = await requestUserInteraction({
          deps,
          toolCallId,
          threadKey: threadScopeKey(scope),
          request: {
            kind: "permission",
            action: "delete-annotation",
            subject: subjects.length === 1 ? subjects[0] : subjects.map((item, i) => `${i + 1}. ${item}`).join("\n"),
          },
          signal,
          onUpdate,
        });
        details = interaction.details;
        if (interaction.answer.cancelled || interaction.answer.optionId !== "approve")
          return { ...textResult({ committed: false, reason: "User declined." }), details };
      }
      return { ...textResult(await deps.annotations.applyChanges(changes, signal)), details };
    },
  };
}
