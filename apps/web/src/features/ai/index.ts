/**
 * The AI feature's public surface for other features (see the
 * `features-via-public-index` dependency rule). Only what another feature
 * legitimately shares is exported here.
 */

// Plugin inference runs on the app's one agent runtime, not a parallel client.
export { getAgentRuntime } from "./agent/agent-runtime";
// A plugin's declared model choices (llm 1.8) resolve against the connection
// settings, and its settings page picks them with the AI model control.
export {
  AI_CONFIG_KEY,
  getAIConfig,
  getPluginModel,
  getStoredProviderSettings,
  PROVIDER_LABELS,
  savePluginModel,
  SUBSCRIPTION_MODELS,
  type AIProvider,
} from "./lib/ai-config";
export { isCatalogProvider } from "./lib/model-catalog";

// The Agent page lists, opens and starts global threads.
export { activeGlobalThreadAtom } from "./state/global-thread";
export { newGlobalThreadId } from "./lib/conversation-store";
