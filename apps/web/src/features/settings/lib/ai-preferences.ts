import { localKV } from "@/platform/local-store";

export const AI_PREFERENCES_KEY = "read-aware-ai-preferences";
const STORAGE_KEY = AI_PREFERENCES_KEY;

/** Reader-surfaced AI capabilities. Toggles gate features as they ship. */
export type AIFeatureKey = "explainSelection" | "defineTerm" | "translate" | "summarizeChapter" | "askConversation";

/**
 * Reader-surfaced AI capabilities in display order. Labels and descriptions are
 * localized — see the `settings` catalog under `ai.featureList.<key>`.
 */
export const AI_FEATURE_KEYS: AIFeatureKey[] = [
  "explainSelection",
  "defineTerm",
  "translate",
  "summarizeChapter",
  "askConversation",
];

export type AIPreferences = {
  features: Record<AIFeatureKey, boolean>;
  buildMemory: boolean;
  sendHighlightedText: boolean;
  sendSurroundingContext: boolean;
  /**
   * Auto-scroll the chat transcript while a reply streams in. Off (default)
   * keeps the view anchored where the reply begins — nobody reads at token
   * speed. Even when on, a user scroll-up suspends following for that turn.
   */
  followStreaming: boolean;
};

export const DEFAULT_AI_PREFERENCES: AIPreferences = {
  features: {
    explainSelection: true,
    defineTerm: true,
    translate: true,
    summarizeChapter: true,
    askConversation: true,
  },
  buildMemory: true,
  sendHighlightedText: true,
  sendSurroundingContext: true,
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
 * saving preferences. Two of them are the reader's privacy: anything that is
 * not a stored switch reads as the default, never as "on" for being truthy.
 */
export function normalizeAIPreferences(stored: Partial<AIPreferences>): AIPreferences {
  const toggle = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);
  const features: Partial<Record<AIFeatureKey, unknown>> = stored.features ?? {};
  return {
    features: Object.fromEntries(
      AI_FEATURE_KEYS.map((key) => [key, toggle(features[key], DEFAULT_AI_PREFERENCES.features[key])]),
    ) as Record<AIFeatureKey, boolean>,
    buildMemory: toggle(stored.buildMemory, DEFAULT_AI_PREFERENCES.buildMemory),
    sendHighlightedText: toggle(stored.sendHighlightedText, DEFAULT_AI_PREFERENCES.sendHighlightedText),
    sendSurroundingContext: toggle(stored.sendSurroundingContext, DEFAULT_AI_PREFERENCES.sendSurroundingContext),
    followStreaming: toggle(stored.followStreaming, DEFAULT_AI_PREFERENCES.followStreaming),
  };
}

export function saveAIPreferences(prefs: AIPreferences): void {
  localKV.setItem(STORAGE_KEY, JSON.stringify(normalizeAIPreferences(prefs)));
}
