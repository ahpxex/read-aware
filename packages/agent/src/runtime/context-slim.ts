/**
 * transformContext 的上下文瘦身（windowByTurns 之后接在同一条链上）：
 * 已结束轮次里的大工具结果（整章正文、全书检索命中）对后续往返几乎没有
 * 边际价值，却在每次请求里原样重传。把最后一个用户消息*之前*的超长
 * toolResult 折叠成短存根 —— 当前轮内的工具结果永远完整保留，所以一轮
 * 多次往返之间前缀稳定，不破坏 provider 的 prompt cache。
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { windowByTurns } from "./windowing";

const KEEP_CHARS = 600;

interface ToolResultLike {
  role?: string;
  toolName?: string;
  content?: Array<{ type: string; text?: string }>;
}

export function elideStaleToolResults(messages: AgentMessage[], keepChars = KEEP_CHARS): AgentMessage[] {
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if ((messages[i] as { role?: string }).role === "user") {
      lastUserIndex = i;
      break;
    }
  }
  if (lastUserIndex <= 0) return messages;

  return messages.map((message, index) => (index < lastUserIndex ? elided(message, keepChars) : message));
}

/** A tool result cut to its beginning and a note; any other message, and a short result, as it is. */
function elided(
  message: AgentMessage,
  keepChars: number,
  advice = "call the tool again if you need the full data",
): AgentMessage {
  const result = message as ToolResultLike;
  if (result.role !== "toolResult" || !Array.isArray(result.content)) return message;
  const total = result.content.reduce((sum, block) => sum + (block.type === "text" ? (block.text?.length ?? 0) : 0), 0);
  const hasImages = result.content.some((block) => block.type === "image");
  if (total <= keepChars && !hasImages) return message;

  const joined = result.content
    .filter((block) => block.type === "text" && block.text)
    .map((block) => block.text)
    .join("\n");
  const stub = `${joined.slice(0, keepChars)}\n…[${Math.max(0, total - keepChars)} chars${hasImages ? " and image inputs" : ""} of this earlier ${
    result.toolName ?? "tool"
  } result were trimmed from context; ${advice}]`;
  return { ...message, content: [{ type: "text", text: stub }] } as AgentMessage;
}

/** Tokens an image input counts for: about what providers charge for one at the size the app sends. */
const IMAGE_TOKENS = 1_600;

/**
 * Tokens a text costs, on the high side. Latin text runs to several characters
 * a token, Chinese and Japanese to about one, so a shared average would let a
 * Chinese book take three times the room it was given.
 */
export function estimateTextTokens(text: string): number {
  let wide = 0;
  for (let index = 0; index < text.length; index++) if (text.charCodeAt(index) > 0x2ff) wide++;
  return Math.ceil(wide + (text.length - wide) / 3.5);
}

function estimateMessageTokens(message: AgentMessage): number {
  let images = 0;
  const text = JSON.stringify(message, (_key, value: unknown) => {
    if (value && typeof value === "object" && (value as { type?: unknown }).type === "image") {
      images++;
      return undefined;
    }
    return value;
  });
  return estimateTextTokens(text) + images * IMAGE_TOKENS;
}

/** What a request to this model may hold: its window, less room for the reply and for the estimate's error. */
export function contextTokenBudget(model: { contextWindow: number; maxTokens: number }): number {
  const reply = Math.min(model.maxTokens, model.contextWindow / 4);
  return Math.floor((model.contextWindow - reply) * 0.9);
}

/**
 * Keep a request within the model's window. One turn can call many tools (a
 * shelf listing, a dozen chapters), and nothing of the turn under way is
 * trimmed by `elideStaleToolResults`; a request past the window fails the turn,
 * and with it everything it had gathered. The turn's oldest tool results are
 * trimmed first. Those the model has not seen yet come last and keep as much as
 * fits, since a stub would only have it make the same call again. When that is
 * not enough, whole earlier turns go, never the reader's current message.
 */
export function fitContextWindow(messages: AgentMessage[], budget: number, keepChars = KEEP_CHARS): AgentMessage[] {
  const costs = messages.map(estimateMessageTokens);
  let excess = costs.reduce((sum, cost) => sum + cost, 0) - budget;
  if (excess <= 0 || !Number.isFinite(budget)) return messages;

  const fitted = [...messages];
  const unseenFrom = messages.map((message) => message.role).lastIndexOf("assistant");
  for (let index = 0; index < fitted.length && excess > 0; index++) {
    const unseen = index > unseenFrom;
    // The share of it that fits, less a little for the note that says so.
    const room = Math.max(0, 1 - excess / costs[index]!) * JSON.stringify(fitted[index]).length - 1_000;
    const shorter = unseen
      ? elided(fitted[index]!, Math.max(keepChars, Math.floor(room)), "ask for less at a time instead of repeating it")
      : elided(fitted[index]!, keepChars);
    if (shorter === fitted[index]) continue;
    fitted[index] = shorter;
    const cost = estimateMessageTokens(shorter);
    excess -= costs[index]! - cost;
    costs[index] = cost;
  }

  const turns = fitted.flatMap((message, index) => (message.role === "user" ? [index] : []));
  for (let dropped = 0; dropped < turns.length - 1 && excess > 0; dropped++) {
    for (let index = turns[dropped]!; index < turns[dropped + 1]!; index++) excess -= costs[index]!;
    if (excess <= 0 || dropped === turns.length - 2) return windowByTurns(fitted, turns.length - 1 - dropped);
  }
  return fitted;
}

/** Release pixel payloads from the retained agent state when a turn has ended. */
export function releaseToolImages(
  messages: AgentMessage[],
  note = "[Image input released after this turn; reread its descriptor for visual inspection.]",
): AgentMessage[] {
  return messages.map((message) => {
    const result = message as ToolResultLike;
    if (
      (result.role !== "toolResult" && result.role !== "user") ||
      !Array.isArray(result.content) ||
      !result.content.some((block) => block.type === "image")
    )
      return message;
    return {
      ...message,
      content: [...result.content.filter((block) => block.type !== "image"), { type: "text", text: note }],
    } as AgentMessage;
  });
}
