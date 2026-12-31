/**
 * Words a plugin puts into the message field its action was chosen at
 * (`{ draft }`). Only what a `composerActions` action answers or opens has such
 * a field; anywhere else the result is refused.
 */
import { invalidInput } from "./contribution-input";

/** Puts words into the message field the action was chosen at. */
export type PluginDraftTarget = (text: string) => void;

/** As much as a conversation takes in one message (`normalizeConversationTurnRequest`). */
const MAX_DRAFT_LENGTH = 65_536;

export function composeWith(target: PluginDraftTarget | undefined, draft: unknown): void {
  if (!target) throw invalidInput("Only an action of a message field can put words into it");
  if (typeof draft !== "string" || !draft.trim() || draft.length > MAX_DRAFT_LENGTH)
    throw invalidInput(`A draft must contain 1-${MAX_DRAFT_LENGTH} characters`);
  target(draft.trim());
}
