import { mergeThinkingText } from "./chat-stream";
import type { ChatAssistantPart, ChatThinkingPart, ChatToolPart } from "./chat-types";

export interface ChatActivityPart {
  type: "activity";
  /** The turn's tool calls, in the order they ran. */
  tools: ChatToolPart[];
  /** Every reasoning run of the turn as one text; empty when the model showed none. */
  thought: string;
  /**
   * Answer prose already follows the group's position. A later tool round must
   * not unfold the group above text the reader may be reading.
   */
  precedesProse: boolean;
}

/** What a turn shows: its prose, references and prompts, and the activity group. */
export type ChatVisiblePart = Exclude<ChatAssistantPart, ChatToolPart | ChatThinkingPart> | ChatActivityPart;

const isWork = (part: ChatAssistantPart): part is ChatToolPart | ChatThinkingPart =>
  part.type === "tool" || part.type === "thinking";

/**
 * Presentation only: collect a turn's tools and reasoning in one disclosure,
 * placed where the work began. Its place never changes while the turn
 * streams, so new rounds grow the group instead of moving or remounting it.
 * Keep prose, references and interaction prompts in their original order and
 * outside the disclosure, including prompts waiting on a running tool.
 * Persisted parts and the agent's timeline are never changed.
 */
export function groupChatActivity(
  parts: ChatAssistantPart[],
  { dedupeThought = false }: { dedupeThought?: boolean } = {},
): ChatVisiblePart[] {
  // Reasoning that is still blank shows nothing yet.
  const showsWork = (part: ChatAssistantPart) =>
    part.type === "tool" || (part.type === "thinking" && part.text.trim().length > 0);
  const visible: ChatVisiblePart[] = [];
  if (!parts.some(showsWork)) {
    for (const part of parts) if (!isWork(part)) visible.push(part);
    return visible;
  }
  const activity: ChatActivityPart = {
    type: "activity",
    tools: parts.filter((part): part is ChatToolPart => part.type === "tool"),
    thought: mergeThinkingText(parts, dedupeThought),
    precedesProse: false,
  };
  let placed = false;
  for (const part of parts) {
    if (isWork(part)) {
      if (!placed && showsWork(part)) {
        visible.push(activity);
        placed = true;
      }
    } else {
      if (part.type === "text" && placed && part.text.trim()) activity.precedesProse = true;
      visible.push(part);
    }
  }
  return visible;
}
