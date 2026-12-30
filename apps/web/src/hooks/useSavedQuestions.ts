import { useSyncExternalStore } from "react";
import { getSavedQuestions, subscribeSavedQuestions, type SavedQuestion } from "../domain/saved-questions";

/** The reader's saved questions, the oldest first. */
export function useSavedQuestions(): readonly SavedQuestion[] {
  return useSyncExternalStore(subscribeSavedQuestions, getSavedQuestions, getSavedQuestions);
}
