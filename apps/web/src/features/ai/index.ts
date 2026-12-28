/**
 * The AI feature's public surface for other features (see the
 * `features-via-public-index` dependency rule). Only what another feature
 * legitimately shares is exported here.
 */

// Plugin inference runs on the app's one agent runtime, not a parallel client.
export { getAgentRuntime, resolveAgentRuntime } from "./agent/agent-runtime";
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
// The reader holds the open book's conversation for its panels and note cards.
export { BookChatProvider } from "./components/BookChatProvider";
// The AI settings form edits the connection: it drafts, writes and clears it,
// and follows the configuration as the store reads it back.
export {
  apiKeyReadFailure,
  asStoredAIConfig,
  clearAIConfig,
  DEFAULT_MODELS,
  DEFAULT_THINKING_LEVEL,
  getStoredApiKey,
  saveAIConfig,
  type AIConfig,
  type ThinkingLevel,
} from "./lib/ai-config";

// Testing a connection sends text to its service, so it asks first like any request.
export { requestAIConsent } from "./lib/ai-consent";

// The Agent page lists, opens and starts global threads.
export { activeGlobalThreadAtom } from "./state/global-thread";
export { newGlobalThreadId } from "./lib/conversation-store";
// Deleting a thread drops the unsent draft its composer kept.
export { discardComposerDraftAtom } from "./state/composer-drafts";

// A book's conversation reads as notes on the book: the reader's notes show
// its questions where they were asked, and the reader's marks on its answers.
export {
  conversationNoteCommands,
  observeConversationNotes,
  type AnswerMark,
  type ConversationNote,
  type ConversationNotesObservation,
} from "./lib/observe-conversation-notes";
export {
  exchangeAnswerText,
  noteMessageIds,
  passageNoteKey,
  type ConversationExchange,
  type QuestionPlace,
} from "./lib/conversation-notes";
// The notes lists show a book's questions as threads among its marks.
export { questionThread } from "./lib/question-threads";
export { useQuestionThreads, type QuestionThreads, type QuestionThreadsScope } from "./hooks/useQuestionThreads";
// The notes pages outside the reader open a thread where it was asked.
export { useQuestionNotes, type QuestionNotes } from "./hooks/useQuestionNotes";
// A passage's note card shows its questions and answers among its notes.
export { NoteExchange } from "./components/NoteExchange";
// The Agent page's threads mark their answers as a book's conversation does.
export { useAnswerMarks } from "./hooks/useAnswerMarks";
// And answer to words of a reply the same way.
export { useQuoteReply } from "./hooks/useQuoteReply";
