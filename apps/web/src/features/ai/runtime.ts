/**
 * The AI feature's public surface without its interface: the app's one agent
 * runtime and the connection it uses. Plugins run on these, and the AI
 * feature's own menus carry plugin actions, so what plugins need stays apart
 * from the components the index exports: importing both from one module would
 * close an import cycle.
 */

// Plugin inference runs on the app's one agent runtime, not a parallel client.
export { resolveAgentRuntime } from "./agent/agent-runtime";
export { getAIConfig, getPluginModel } from "./lib/ai-config";

// A book's notes hold the questions asked about it, for a plugin that may read both.
export { bookQuestionThreads, booksWithQuestions } from "./lib/question-threads";

// A plugin's words for the Agent wait in a new conversation's message field.
export { startConversationWith } from "./lib/open-conversation";
