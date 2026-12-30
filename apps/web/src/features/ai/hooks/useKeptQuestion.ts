import { useState } from "react";
import {
  canSaveQuestion,
  deleteQuestion,
  saveQuestion,
  SAVED_QUESTION_LIMITS,
  type SavedQuestion,
} from "@/domain/saved-questions";
import { useSavedQuestions } from "@/hooks/useSavedQuestions";
import { useLocale } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { isReadingAiPrompt } from "../lib/reading-ai-prompts";

const log = createLogger("saved-questions");

export type KeptQuestion = {
  /** The question can be kept: it is not yet, and is the reader's own. */
  offered: boolean;
  /** It was kept from here, and still is. */
  kept: SavedQuestion | undefined;
  /** The name being typed for it, or null. */
  name: string | null;
  setName: (name: string | null) => void;
  busy: boolean;
  keep: () => void;
  rename: () => void;
  undo: () => void;
};

/**
 * Keeping a question just asked, to ask again at one press: kept as it was
 * written, then given a name or taken back in the same place. A write the
 * store refuses is reported by the store, and nothing here changes.
 */
export function useKeptQuestion(text: string): KeptQuestion {
  const questions = useSavedQuestions();
  const locale = useLocale();
  const [keptId, setKeptId] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const kept = keptId === null ? undefined : questions.find((question) => question.id === keptId);

  const settle = async (write: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await write();
    } catch (error) {
      log.warn("saved question not stored", error);
    } finally {
      setBusy(false);
    }
  };

  return {
    offered:
      !kept &&
      canSaveQuestion(text) &&
      !questions.some((question) => question.text === text.trim()) &&
      !isReadingAiPrompt(locale, text),
    kept,
    name,
    setName: (next) => setName(next === null ? null : next.slice(0, SAVED_QUESTION_LIMITS.name)),
    busy,
    keep: () => void settle(async () => setKeptId(await saveQuestion({ text }))),
    rename: () =>
      void settle(async () => {
        if (!kept || name === null) return;
        await saveQuestion({ id: kept.id, name, text: kept.text });
        setName(null);
      }),
    undo: () => void settle(async () => kept && (await deleteQuestion(kept.id))),
  };
}
