import { localKV } from "@/platform/local-store";
import { SAVED_QUESTION_PREFIX } from "@/platform/saved-question-key";

/** For a story's `beforeEach`: the reader has these saved questions while it shows, and no others after. */
export function withSavedQuestions(questions: readonly { id: string; name?: string; text: string }[]) {
  return () => {
    questions.forEach(({ id, name = "", text }, index) => {
      const createdAt = new Date(Date.UTC(2026, 11, 1, 9, index)).toISOString();
      localKV.setItem(SAVED_QUESTION_PREFIX + id, JSON.stringify({ name, text, createdAt }));
    });
    return () => questions.forEach(({ id }) => localKV.removeItem(SAVED_QUESTION_PREFIX + id));
  };
}

export const STORY_QUESTIONS = [
  { id: "plain", name: "In plain words", text: "Say this again in plain words, without losing anything." },
  { id: "quiz", name: "Quiz me", text: "Ask me three questions about this, one at a time." },
  { id: "today", text: "What would the author make of this today?" },
] as const;
