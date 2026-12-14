/**
 * 巩固批处理（doc §4 写管道第 3 步）—— 记忆库不退化成噪音的机制：
 *   1. 衰减（确定性代码）：久未强化的低证据记忆降置信，跌破阈值即遗忘
 *   2. 去重合并 / 矛盾消解 / book→global 升格（fast 模型判断 + 代码闸门）
 * 由宿主在空闲时触发（AgentRuntime.consolidate()）；所有变更经
 * MemoryPort.applyMemoryChanges 落库，实现方翻译成 memory.* 事件。
 */
import { boundedMemoryComplete } from "./model-budget";
import { consolidationBatchKey, consolidationListingLine, planConsolidationBatches } from "./consolidation-batches";
import type { ConsolidationCheckpoint } from "./consolidation-checkpoint";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { CompleteFn } from "../models/complete";
import type { MemorySnapshot } from "@read-aware/core";
import type { AgentLogPort, MemoryChange, MemoryPort, MemoryRecord } from "../ports";

// ---- 衰减（纯函数，可独立测试） --------------------------------------------

const DECAY_AFTER_DAYS = 30;
const DECAY_FACTOR = 0.85;
const FORGET_BELOW = 0.15;

export function decayChanges(memories: MemoryRecord[], now: number): MemoryChange[] {
  const changes: MemoryChange[] = [];
  for (const memory of memories) {
    if (memory.pinned) continue;
    const ageDays = (now - Date.parse(memory.updatedAt)) / 86_400_000;
    if (ageDays < DECAY_AFTER_DAYS) continue;
    const decayed = Number((memory.importance * DECAY_FACTOR).toFixed(3));
    if (decayed < FORGET_BELOW && memory.evidenceCount < 2) {
      changes.push({ type: "forget", id: memory.id });
    } else if (decayed < memory.importance) {
      changes.push({ type: "decay", id: memory.id, importance: decayed });
    }
  }
  return changes;
}

// ---- LLM 判断：合并 / 矛盾 / 升格 -------------------------------------------

const CONSOLIDATION_PROMPT = `You are the consolidation pass over a reader's long-term memory store. Given the memory list, propose:
- "merges": pairs where two memories state substantially the same thing (any scope). keep = the better-phrased/higher-evidence one, drop = the duplicate.
- "contradictions": pairs where memories conflict. winner = the newer or better-evidenced one, loser = the outdated one.
- "promotions": memories in a book scope that are really about the reader themself or a cross-book pattern, worth promoting. scope = "user" or "global".

Be conservative: when unsure, propose nothing. Do not invent ids.
Output STRICT JSON only:
{"merges": [{"keep": "id", "drop": "id"}], "contradictions": [{"winner": "id", "loser": "id"}], "promotions": [{"id": "id", "scope": "user"}]}`;

/** 升格闸门：模型提议之外的硬条件（doc §4：反复出现才升格）。 */
const PROMOTE_MIN_EVIDENCE = 3;

function messageText(message: AssistantMessage): string {
  return message.content
    .filter((block): block is { type: "text"; text: string } => block.type === "text")
    .map((block) => block.text)
    .join("");
}

function parseJson(raw: string): Record<string, unknown> | undefined {
  const cleaned = raw.replace(/```(?:json)?/g, "").trim();
  try {
    return JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start === -1 || end <= start) return undefined;
    try {
      return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }
}

async function judgementChanges(
  memories: MemoryRecord[],
  complete: CompleteFn,
  model: Model<Api>,
  log?: AgentLogPort,
): Promise<{ changes: MemoryChange[]; succeeded: boolean }> {
  if (memories.length < 2) return { changes: [], succeeded: true };
  const listing = memories.map(consolidationListingLine).join("\n");
  let parsed: Record<string, unknown> | undefined;
  try {
    const message = await boundedMemoryComplete(complete)(
      model,
      {
        systemPrompt: CONSOLIDATION_PROMPT,
        messages: [{ role: "user", content: listing, timestamp: Date.now() }],
      },
      { maxTokens: 4096 },
    );
    if (message.stopReason !== "stop") {
      log?.warn("memory consolidation judgement did not complete", {
        stopReason: message.stopReason,
        error: message.errorMessage,
      });
      return { changes: [], succeeded: false };
    }
    parsed = parseJson(messageText(message));
  } catch (error) {
    // "No changes" is a safe degradation, but a dead consolidation pass must
    // not be indistinguishable from a quiet one.
    log?.warn("memory consolidation judgement failed", error);
    return { changes: [], succeeded: false };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    log?.warn("memory consolidation output was not parseable JSON");
    return { changes: [], succeeded: false };
  }

  const byId = new Map(memories.map((memory) => [memory.id, memory]));
  const changes: MemoryChange[] = [];
  const touched = new Set<string>();
  const touch = (...ids: string[]) => ids.forEach((id) => touched.add(id));

  const { merges, contradictions, promotions } = parsed as {
    merges?: Array<{ keep?: unknown; drop?: unknown }>;
    contradictions?: Array<{ winner?: unknown; loser?: unknown }>;
    promotions?: Array<{ id?: unknown; scope?: unknown }>;
  };

  for (const merge of Array.isArray(merges) ? merges : []) {
    if (!merge || typeof merge !== "object") continue;
    const keep = typeof merge.keep === "string" ? byId.get(merge.keep) : undefined;
    const drop = typeof merge.drop === "string" ? byId.get(merge.drop) : undefined;
    if (!keep || !drop || keep.id === drop.id || touched.has(drop.id) || touched.has(keep.id) || drop.pinned) continue;
    changes.push({ type: "supersede", id: drop.id, byId: keep.id });
    touch(drop.id, keep.id);
  }

  for (const conflict of Array.isArray(contradictions) ? contradictions : []) {
    if (!conflict || typeof conflict !== "object") continue;
    const winner = typeof conflict.winner === "string" ? byId.get(conflict.winner) : undefined;
    const loser = typeof conflict.loser === "string" ? byId.get(conflict.loser) : undefined;
    if (!winner || !loser || winner.id === loser.id || touched.has(loser.id) || touched.has(winner.id) || loser.pinned)
      continue;
    changes.push({ type: "supersede", id: loser.id, byId: winner.id });
    touch(loser.id, winner.id);
  }

  for (const promotion of Array.isArray(promotions) ? promotions : []) {
    if (!promotion || typeof promotion !== "object") continue;
    const memory = typeof promotion.id === "string" ? byId.get(promotion.id) : undefined;
    if (!memory || touched.has(memory.id)) continue;
    if (!memory.scope.startsWith("book:")) continue;
    if (memory.evidenceCount < PROMOTE_MIN_EVIDENCE) continue;
    if (promotion.scope !== "user" && promotion.scope !== "global") continue;
    changes.push({ type: "promote", id: memory.id, scope: promotion.scope });
    touch(memory.id);
  }

  return { changes, succeeded: true };
}

// ---- 入口 -------------------------------------------------------------------

export interface ConsolidationReport {
  identity?: import("./identity-consolidation").IdentityReport;
  decayed: number;
  forgotten: number;
  merged: number;
  promoted: number;
}

export interface RunConsolidationInput {
  log?: AgentLogPort;
  memory: MemoryPort;
  complete: CompleteFn;
  model: Model<Api>;
  /** 注入时钟便于测试；缺省取当前时间 */
  now?: number;
  /** Already captured by the idle gate: the read set every commit is conditioned on. */
  snapshots?: MemorySnapshot[];
  /** Judge only the next batch it has not settled, and record the outcome. Without one,
   * every batch is judged. */
  checkpoint?: ConsolidationCheckpoint;
  /** With a checkpoint: judge every batch anyway (an explicit consolidate request). */
  judgeAll?: boolean;
}

export async function runConsolidation(input: RunConsolidationInput): Promise<ConsolidationReport> {
  return (await runConsolidationPass(input)).report;
}

/** Decay changes per commit when they are not part of a judged batch's plan. */
const DECAY_COMMIT_ROWS = 200;

/**
 * Every commit is conditioned only on the rows it changes (a merge's winner and loser, a
 * promoted or decayed memory), so a store of any size commits in small transactions, and a
 * concurrent edit rejects exactly the plans that read the edited row. Decay of a judged
 * batch's members commits together with its judgement, so a rejected plan leaves those rows
 * as they were; decay elsewhere commits first, in bounded chunks.
 */
export async function runConsolidationPass(input: RunConsolidationInput) {
  const now = input.now ?? Date.now();
  const snapshots = input.snapshots ?? (await input.memory.snapshotMemories());
  const working = new Map(snapshots.map((snapshot) => [snapshot.memory.id, snapshot]));
  const splice = async (changes: MemoryChange[], ids: Iterable<string>) => {
    const read = [...new Set(ids)].map((id) => working.get(id)!);
    const receipt = await input.memory.applyMemoryChanges(changes, read);
    for (const snapshot of read) working.delete(snapshot.memory.id);
    for (const snapshot of receipt) working.set(snapshot.memory.id, snapshot);
  };

  const decay = decayChanges(
    snapshots.map((snapshot) => snapshot.memory),
    now,
  );
  const decayOf = new Map(decay.map((change) => [change.id, change]));
  const batches = planConsolidationBatches(snapshots);
  input.checkpoint?.retain(batches);
  const judged = !input.checkpoint || input.judgeAll ? batches : input.checkpoint.pending(batches).slice(0, 1);
  const judgedIds = new Set(judged.flatMap((batch) => batch.snapshots.map((snapshot) => snapshot.memory.id)));

  const report: ConsolidationReport = { decayed: 0, forgotten: 0, merged: 0, promoted: 0 };
  const count = (changes: MemoryChange[]) => {
    for (const change of changes) {
      if (change.type === "decay") report.decayed++;
      else if (change.type === "forget") report.forgotten++;
      else if (change.type === "supersede") report.merged++;
      else report.promoted++;
    }
  };

  const outside = decay.filter((change) => !judgedIds.has(change.id));
  for (let start = 0; start < outside.length; start += DECAY_COMMIT_ROWS) {
    const part = outside.slice(start, start + DECAY_COMMIT_ROWS);
    await splice(
      part,
      part.map((change) => change.id),
    );
    count(part);
  }

  let judgmentSucceeded = true;
  const applied = new Set<string>();
  for (const batch of judged) {
    const members = batch.snapshots.map((snapshot) => snapshot.memory.id).filter((id) => working.has(id));
    const batchDecay = members.flatMap((id) => {
      const change = decayOf.get(id);
      return change && !applied.has(id) ? [change] : [];
    });
    const forgotten = new Set(batchDecay.filter((change) => change.type === "forget").map((change) => change.id));
    const listed = members.filter((id) => !forgotten.has(id)).map((id) => working.get(id)!.memory);
    const judgment = await judgementChanges(listed, input.complete, input.model, input.log);
    const changes = [...batchDecay, ...judgment.changes];
    if (changes.length) {
      try {
        await splice(
          changes,
          changes.flatMap((change) =>
            change.type === "supersede" && change.byId ? [change.id, change.byId] : [change.id],
          ),
        );
      } catch (error) {
        input.checkpoint?.settle(batch.key, false);
        throw error;
      }
      for (const change of batchDecay) applied.add(change.id);
      count(changes);
    }
    judgmentSucceeded &&= judgment.succeeded;
    // Settle what the batch is now, so the next read finds it judged unless something changed.
    input.checkpoint?.settle(
      consolidationBatchKey(members.filter((id) => working.has(id)).map((id) => working.get(id)!)),
      judgment.succeeded,
    );
  }

  return { snapshots: [...working.values()], judgmentSucceeded, report };
}
