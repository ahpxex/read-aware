/**
 * 持久化转录（TurnRecord）↔ pi AgentMessage 的换算。
 * 水化出的助手消息借用当前模型的 api/provider 标识，保证 pi-ai 的
 * 跨 provider 消息变换把它们当作已知格式处理。
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Model, Usage } from "@earendil-works/pi-ai";
import type { TurnAttachment, TurnQuote, TurnRecord } from "../ports";

const quoteLines = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

/** A reader's turn as the model reads it: the passages it asks about, the words of earlier replies it quotes, then its text. */
export function formatUserTurn(content: string, attachments?: TurnAttachment[], quotes?: TurnQuote[]): string {
  const passages = (attachments ?? []).map((attachment) => {
    const body = quoteLines(attachment.text);
    return attachment.chapter ? `${body}\n> — ${attachment.chapter}` : body;
  });
  // Said apart from book passages: the model must not take its own words for the book's.
  const replies = (quotes ?? []).map(
    (quote) => `[The reader is replying to these words of your earlier answer:]\n${quoteLines(quote.text)}`,
  );
  return [...passages, ...replies, content].filter(Boolean).join("\n\n");
}

function emptyUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export function turnRecordsToMessages(records: TurnRecord[], model: Model<Api>): AgentMessage[] {
  return records.map((record) => {
    const timestamp = Date.parse(record.createdAt) || Date.now();
    if (record.role === "user") {
      return {
        role: "user",
        content: formatUserTurn(record.content, record.attachments, record.quotes),
        timestamp,
      };
    }
    const assistant: AssistantMessage = {
      role: "assistant",
      content: [{ type: "text", text: record.content }],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: emptyUsage(),
      stopReason: "stop",
      timestamp,
    };
    return assistant;
  });
}

/**
 * 本轮之前的转录。宿主在本轮开始前持久化用户消息、结束后持久化回复，
 * 所以并发读取者可能看到两条都没有、只有一条或两条都有——稳定的只有身份：
 * 从 id === turnId 的记录起（含其后）都属于本轮或更晚。没有 turnId、或本轮
 * 尚未落库时，读到的每条记录都早于本轮。
 */
export function historyBeforeTurn(records: TurnRecord[], turnId?: string): TurnRecord[] {
  if (turnId === undefined) return records;
  const index = records.findIndex((record) => record.id === turnId);
  return index < 0 ? records : records.slice(0, index);
}

/** Host message ids separate turns for the runtime; they carry nothing for a model. */
export function turnsForModel<T extends TurnRecord>(records: T[]): Array<Omit<T, "id">> {
  return records.map(({ id: _hostId, ...turn }) => turn);
}

/**
 * 书线程无状态装配的历史尾巴：默认仍是最后一次完整的
 * user↔assistant 交换；需要重建安全边界时，调用方可以请求固定数量的
 * 最近完整交换。尾部未完成的 user 记录始终不会被装配，避免把当前问题
 * 重复喂给 Agent。
 */
export function lastTurnTail(records: TurnRecord[], maxTurns = 1): TurnRecord[] {
  const limit = Number.isFinite(maxTurns) ? Math.floor(maxTurns) : 0;
  if (limit <= 0) return [];

  let end = -1;
  let start = -1;
  let completeTurns = 0;
  for (let index = records.length - 1; index >= 0; index -= 1) {
    if (records[index]?.role !== "assistant") continue;
    if (end < 0) end = index + 1;
    start = records[index - 1]?.role === "user" ? index - 1 : index;
    completeTurns += 1;
    if (completeTurns >= limit) break;
  }
  return start >= 0 && end > start ? records.slice(start, end) : [];
}

export function lastAssistantText(messages: AgentMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if ("role" in message && message.role === "assistant" && Array.isArray(message.content)) {
      return message.content
        .filter((block): block is { type: "text"; text: string } => block.type === "text")
        .map((block) => block.text)
        .join("");
    }
  }
  return "";
}
