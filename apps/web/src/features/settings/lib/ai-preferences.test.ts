import { expect, test } from "bun:test";
import { normalizeAIPreferences } from "./ai-preferences";

test("switches of earlier versions are left behind while the ones that remain survive", () => {
  const legacy = {
    localOnly: true,
    features: { translate: false, askConversation: false },
    sendHighlightedText: false,
    sendSurroundingContext: false,
    buildMemory: false,
    followStreaming: true,
  };
  expect(normalizeAIPreferences(legacy)).toEqual({ buildMemory: false, followStreaming: true });
});
