import { localKV } from "@/platform/local-store";

export const AI_PREFERENCES_KEY = "read-aware-ai-preferences";
const STORAGE_KEY = AI_PREFERENCES_KEY;

export type AIPreferences = {
  buildMemory: boolean;
  /**
   * Auto-scroll the chat transcript while a reply streams in. Off (default)
   * keeps the view anchored where the reply begins — nobody reads at token
   * speed. Even when on, a user scroll-up suspends following for that turn.
   */
  followStreaming: boolean;
};

export const DEFAULT_AI_PREFERENCES: AIPreferences = {
  buildMemory: true,
  followStreaming: false,
};

export function getAIPreferences(): AIPreferences {
  try {
    const raw = localKV.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_AI_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<AIPreferences>;
    return normalizeAIPreferences(parsed);
  } catch {
    return DEFAULT_AI_PREFERENCES;
  }
}

/**
 * Keep only supported fields, each a switch that is on or off, when reading or
 * saving preferences: anything that is not a stored switch reads as the
 * default, never as "on" for being truthy. Fields of earlier versions (the
 * switches per feature and per kind of text sent) are left behind here.
 */
export function normalizeAIPreferences(stored: Partial<AIPreferences>): AIPreferences {
  const toggle = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);
  return {
    buildMemory: toggle(stored.buildMemory, DEFAULT_AI_PREFERENCES.buildMemory),
    followStreaming: toggle(stored.followStreaming, DEFAULT_AI_PREFERENCES.followStreaming),
  };
}

export function saveAIPreferences(prefs: AIPreferences): void {
  localKV.setItem(STORAGE_KEY, JSON.stringify(normalizeAIPreferences(prefs)));
}
