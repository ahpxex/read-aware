import { useState } from "react";
import { canSaveQuestion, deleteQuestion, saveQuestion, type SavedQuestion } from "@/domain/saved-questions";
import { createLogger } from "@/platform/logger";

const log = createLogger("saved-questions");

/** A question being written: a new one, perhaps from a starter, or one the reader has. */
export type QuestionDraft = Pick<SavedQuestion, "name" | "text"> & { id?: string };

/**
 * The form of one saved question. It closes once the question is stored; a
 * write the store refuses is reported by the store, and the form stays as it
 * was, with what was typed.
 */
export function useQuestionEditor(initial: QuestionDraft, onClose: () => void) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const settle = async (write: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await write();
      onClose();
    } catch (error) {
      log.warn("saved question not stored", error);
      setBusy(false);
      setConfirming(false);
    }
  };

  return {
    draft,
    busy,
    ready: canSaveQuestion(draft.text),
    change: (patch: Partial<Pick<QuestionDraft, "name" | "text">>) => setDraft((was) => ({ ...was, ...patch })),
    save: () => settle(() => saveQuestion(draft)),
    /** Whether the reader is being asked if the question may go. */
    confirming,
    setConfirming,
    remove: () => settle(async () => draft.id && (await deleteQuestion(draft.id))),
  };
}
