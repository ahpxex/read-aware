/**
 * Consolidation judges the memory store with one model call per batch. A store whose listing
 * fits one call is one batch, exactly as before; a larger one is split so that no store is
 * too large to consolidate:
 *
 * - user and global memories are anchors: they ride along with every book batch, so book
 *   memories can still merge with them or be promoted past them. When the anchors alone take
 *   more than half a batch, they are judged among themselves in their own batches, and book
 *   batches carry the anchors most likely to matter (pinned, then best evidenced).
 * - book scopes are dealt into buckets by a hash of the scope, so a change in one book only
 *   changes its own bucket's batch. The bucket count is a power of two sized to keep buckets
 *   half full, so it changes only when the store doubles or halves.
 *
 * A batch's key is the exact text the model would judge (plus the pinned flags that gate its
 * proposals). Importance is not in the listing, so time-only decay never asks for a new
 * judgement; edits, merges, promotions, pins and new or retired members do.
 */
import type { MemoryRecord, MemorySnapshot } from "@read-aware/core";

/** Listing characters per call: below boundedMemoryComplete's 262144 with the prompt. */
export const CONSOLIDATION_BATCH_CHARS = 200_000;
/** Rows per call: every store up to the old 1000-memory read limit stays one call. */
export const CONSOLIDATION_BATCH_ROWS = 1000;

export interface ConsolidationLimits {
  chars: number;
  rows: number;
}
const DEFAULT_LIMITS: ConsolidationLimits = { chars: CONSOLIDATION_BATCH_CHARS, rows: CONSOLIDATION_BATCH_ROWS };

export interface ConsolidationBatch {
  key: string;
  snapshots: MemorySnapshot[];
}

export function consolidationListingLine(memory: MemoryRecord): string {
  return `${memory.id} [${memory.scope}] [${memory.kind}] evidence=${memory.evidenceCount} :: ${memory.content}`;
}

const byId = (a: MemorySnapshot, b: MemorySnapshot) =>
  a.memory.id < b.memory.id ? -1 : a.memory.id > b.memory.id ? 1 : 0;
const size = (snapshot: MemorySnapshot) => consolidationListingLine(snapshot.memory).length + 1;
const total = (snapshots: MemorySnapshot[]) => snapshots.reduce((sum, snapshot) => sum + size(snapshot), 0);
const fits = (snapshots: MemorySnapshot[], limits: ConsolidationLimits) =>
  snapshots.length <= limits.rows && total(snapshots) <= limits.chars;

export function consolidationBatchKey(snapshots: MemorySnapshot[]): string {
  return JSON.stringify(
    [...snapshots]
      .sort(byId)
      .map(({ memory }) => [memory.id, memory.pinned ?? false, consolidationListingLine(memory)]),
  );
}

function batch(snapshots: MemorySnapshot[]): ConsolidationBatch {
  return { key: consolidationBatchKey(snapshots), snapshots };
}

/** Greedy, order-preserving chunks within `limits`; an item too large for them stands alone. */
function chunks(snapshots: MemorySnapshot[], limits: ConsolidationLimits): MemorySnapshot[][] {
  const out: MemorySnapshot[][] = [];
  let current: MemorySnapshot[] = [];
  let chars = 0;
  for (const snapshot of snapshots) {
    const next = size(snapshot);
    if (current.length && (current.length + 1 > limits.rows || chars + next > limits.chars)) {
      out.push(current);
      current = [];
      chars = 0;
    }
    current.push(snapshot);
    chars += next;
  }
  if (current.length) out.push(current);
  return out;
}

/** FNV-1a over the scope's UTF-16 units: a stable bucket for a book scope. */
function scopeHash(scope: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < scope.length; index++) {
    hash ^= scope.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

export function planConsolidationBatches(
  snapshots: MemorySnapshot[],
  limits: ConsolidationLimits = DEFAULT_LIMITS,
): ConsolidationBatch[] {
  const all = [...snapshots].sort(byId);
  if (!all.length) return [];
  if (fits(all, limits)) return [batch(all)];

  const half = { chars: Math.floor(limits.chars / 2), rows: Math.floor(limits.rows / 2) };
  const anchors = all.filter(({ memory }) => memory.scope === "user" || memory.scope === "global");
  const books = all.filter(({ memory }) => memory.scope.startsWith("book:"));
  const batches: ConsolidationBatch[] = [];

  let carried = anchors;
  if (!fits(anchors, half)) {
    for (const part of chunks(anchors, limits)) batches.push(batch(part));
    const ranked = [...anchors].sort(
      (a, b) =>
        Number(b.memory.pinned ?? false) - Number(a.memory.pinned ?? false) ||
        b.memory.evidenceCount - a.memory.evidenceCount ||
        byId(a, b),
    );
    carried = [];
    let chars = 0;
    for (const anchor of ranked) {
      if (carried.length + 1 > half.rows || chars + size(anchor) > half.chars) break;
      carried.push(anchor);
      chars += size(anchor);
    }
    carried.sort(byId);
  }
  if (!books.length) return batches;

  const room = { chars: limits.chars - total(carried), rows: limits.rows - carried.length };
  const bookChars = total(books);
  let buckets = 1;
  while (bookChars / buckets > room.chars / 2 || books.length / buckets > room.rows / 2) buckets *= 2;
  const bucketed = new Map<number, MemorySnapshot[]>();
  for (const snapshot of books) {
    const bucket = scopeHash(snapshot.memory.scope) % buckets;
    const members = bucketed.get(bucket) ?? [];
    members.push(snapshot);
    bucketed.set(bucket, members);
  }
  for (const bucket of [...bucketed.keys()].sort((a, b) => a - b)) {
    const members = bucketed
      .get(bucket)!
      .sort((a, b) => (a.memory.scope < b.memory.scope ? -1 : a.memory.scope > b.memory.scope ? 1 : byId(a, b)));
    for (const part of chunks(members, room)) {
      // A single memory larger than the room left beside the anchors is judged on its own.
      batches.push(batch(fits(part, room) ? [...carried, ...part] : part));
    }
  }
  return batches;
}
