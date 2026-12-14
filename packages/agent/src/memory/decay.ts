import type { MemoryChange, MemoryRecord } from "../ports";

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
