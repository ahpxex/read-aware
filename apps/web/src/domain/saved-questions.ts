/**
 * The reader's saved questions: asked at one press, of the selected words from
 * the menu over them and the command palette, and in a chat from its message
 * field.
 *
 * Each question is a KV entry of its own, and the family roams
 * (`platform/roaming-preferences.ts`): questions written on two devices are
 * both kept, and an edit to one never carries an older copy of the others with
 * it. Where a question stands in a menu is this device's, as for every item
 * of it (`features/menus`).
 */
import { AppError } from "@read-aware/core";
import { localKV, onLocalKVChange } from "@/platform/local-store";
import { SAVED_QUESTION_PREFIX } from "@/platform/saved-question-key";

export type SavedQuestion = {
  id: string;
  /** The name the reader gave it; empty when they gave none. */
  name: string;
  /** What the menus and the palette call it: its name, or how it begins. */
  label: string;
  /** What is asked. */
  text: string;
  createdAt: string;
};

export const SAVED_QUESTION_LIMITS = { name: 40, text: 2000 } as const;

/** What a question is called: its name, or else the start of its first line. */
function questionLabel(name: string, text: string): string {
  if (name) return name;
  const line = text.split("\n", 1)[0]!.replace(/\s+/g, " ").trim();
  const letters = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(line));
  const kept = letters[SAVED_QUESTION_LIMITS.name - 1];
  return letters.length > SAVED_QUESTION_LIMITS.name ? `${line.slice(0, kept!.index).trimEnd()}…` : line;
}

function parse(id: string, raw: string): SavedQuestion | null {
  try {
    const value = JSON.parse(raw) as Partial<Record<keyof SavedQuestion, unknown>> | null;
    if (typeof value?.text !== "string" || !value.text.trim()) return null;
    const text = value.text.trim();
    const name = typeof value.name === "string" ? value.name.trim() : "";
    return {
      id,
      name,
      label: questionLabel(name, text),
      text,
      createdAt: typeof value.createdAt === "string" ? value.createdAt : "",
    };
  } catch {
    // A corrupt entry is not a question; saving under its id is the only thing that could mend it.
    return null;
  }
}

let snapshot: readonly SavedQuestion[] | null = null;
const listeners = new Set<() => void>();
onLocalKVChange((key) => {
  if (!key.startsWith(SAVED_QUESTION_PREFIX)) return;
  snapshot = null;
  for (const listener of [...listeners]) listener();
});

/** Every saved question, the oldest first; the same array until one changes. */
export function getSavedQuestions(): readonly SavedQuestion[] {
  snapshot ??= Object.entries(localKV.entries(SAVED_QUESTION_PREFIX))
    .flatMap(([id, raw]) => parse(id, raw) ?? [])
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return snapshot;
}

export function subscribeSavedQuestions(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether `text` can be kept as a question: it says something, within the limit. */
export function canSaveQuestion(text: string): boolean {
  const { length } = text.trim();
  return length > 0 && length <= SAVED_QUESTION_LIMITS.text;
}

/**
 * Adds a question, or changes the one with `id`, and resolves with its id once
 * it is stored. The store reports a refused write.
 */
export async function saveQuestion(input: { id?: string; name?: string; text: string }): Promise<string> {
  const name = input.name?.trim() ?? "";
  const text = input.text.trim();
  if (!canSaveQuestion(text) || name.length > SAVED_QUESTION_LIMITS.name)
    throw new AppError("ui/unavailable", "A saved question needs a text, and both within their limits");
  const id = input.id ?? crypto.randomUUID();
  const createdAt =
    getSavedQuestions().find((question) => question.id === input.id)?.createdAt || new Date().toISOString();
  await localKV.setItemAsync(SAVED_QUESTION_PREFIX + id, JSON.stringify({ name, text, createdAt }), "user");
  return id;
}

export async function deleteQuestion(id: string): Promise<void> {
  await localKV.removeItemAsync(SAVED_QUESTION_PREFIX + id, "user");
}
