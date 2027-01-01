/**
 * Words a plugin has for a message (`{ draft }`). What a `composerActions`
 * action answers or opens puts them into the message field it was chosen at;
 * anywhere else they wait in the message field of a new conversation with the
 * Agent. Nothing is sent: the reader does that, or changes the words first.
 */
import { startConversationWith } from "@/features/ai/runtime";
import { createLogger } from "@/platform/logger";
import { invalidInput } from "./contribution-input";
import { showPluginFailureToast } from "./plugin-toast";

const log = createLogger("plugins");

/** Puts words into the message field the action was chosen at. */
export type PluginDraftTarget = (text: string) => void;

/** As much as a conversation takes in one message (`normalizeConversationTurnRequest`). */
const MAX_DRAFT_LENGTH = 65_536;

const newConversation: PluginDraftTarget = (text) => {
  startConversationWith(text).catch((error: unknown) => {
    log.error("Could not open a conversation with a plugin's words", error);
    showPluginFailureToast(undefined, error);
  });
};

export function composeWith(target: PluginDraftTarget | undefined, draft: unknown): void {
  if (typeof draft !== "string" || !draft.trim() || draft.length > MAX_DRAFT_LENGTH)
    throw invalidInput(`A draft must contain 1-${MAX_DRAFT_LENGTH} characters`);
  (target ?? newConversation)(draft.trim());
}
