import type { MemorySnapshot } from "@read-aware/core";
import { decayChanges } from "./consolidation";
import { planConsolidationBatches, type ConsolidationBatch } from "./consolidation-batches";

/**
 * Caches model work, not the store read: a batch whose judged text is unchanged since a
 * successful judgement is not judged again, while time-only decay is always due when it is.
 * Batches still waiting are offered fresh ones first, then failed ones by their oldest failure,
 * so a batch that keeps failing never starves the rest.
 */
export class ConsolidationCheckpoint {
  private readonly settled = new Set<string>();
  private readonly failed = new Map<string, number>();
  private failures = 0;

  needed(snapshots: MemorySnapshot[], now: number): boolean {
    return (
      decayChanges(
        snapshots.map((snapshot) => snapshot.memory),
        now,
      ).length > 0 || this.pending(planConsolidationBatches(snapshots)).length > 0
    );
  }

  /** Unsettled batches in the order they should be judged. */
  pending(batches: ConsolidationBatch[]): ConsolidationBatch[] {
    return batches
      .map((batch, index) => ({ batch, index }))
      .filter(({ batch }) => !this.settled.has(batch.key))
      .sort((a, b) => (this.failed.get(a.batch.key) ?? 0) - (this.failed.get(b.batch.key) ?? 0) || a.index - b.index)
      .map(({ batch }) => batch);
  }

  /** Forget keys of batches the store no longer has. */
  retain(batches: ConsolidationBatch[]): void {
    const current = new Set(batches.map((batch) => batch.key));
    for (const key of this.settled) if (!current.has(key)) this.settled.delete(key);
    for (const key of this.failed.keys()) if (!current.has(key)) this.failed.delete(key);
  }

  settle(key: string, judgmentSucceeded: boolean): void {
    if (judgmentSucceeded) {
      this.settled.add(key);
      this.failed.delete(key);
    } else {
      this.settled.delete(key);
      this.failed.set(key, ++this.failures);
    }
  }
}
