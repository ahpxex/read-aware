/**
 * Optimistic edits of a value the shelf shows (a book's title and author, its
 * star), keyed by what they edit. Each edit shows at once, and writes to the
 * store may settle in any order. While any of a key's edits is on its way,
 * the newest one shows; once none is, the value is the newest one the store
 * kept. `settle` says what to put back then, and the caller puts it back only
 * over the value the edits left showing: a read of the store that replaced it
 * meanwhile knows better than this ledger.
 */
type Entry<V> = {
  pending: number;
  issued: number;
  /** What the newest edit put on screen. */
  showing: V;
  /** The newest value the store is known to have, and the edit that wrote it (0: none of these). */
  kept: { id: number; value: V };
};

/** Put `to` back where the value is still `from`. */
export type Revert<V> = { from: V; to: V };

export type OptimisticEdit<V> = {
  /** The edit's write settled: `stored` is whether the store took it. Returns what to put back, if anything. */
  settle(stored: boolean): Revert<V> | null;
};

export class OptimisticEdits<V> {
  private readonly entries = new Map<string, Entry<V>>();

  constructor(private readonly same: (a: V, b: V) => boolean) {}

  /** An edit of `key` from `shown`, the value on screen as it starts, to `next`. */
  begin(key: string, shown: V, next: V): OptimisticEdit<V> {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { pending: 0, issued: 0, showing: next, kept: { id: 0, value: shown } };
      this.entries.set(key, entry);
    } else {
      // The screen moved off the last edit's value: the store was read since,
      // and what it read is what the store has.
      if (!this.same(shown, entry.showing)) entry.kept = { id: entry.issued, value: shown };
      entry.showing = next;
    }
    const id = ++entry.issued;
    entry.pending += 1;
    const edits = entry;
    return {
      settle: (stored) => {
        if (stored && id > edits.kept.id) edits.kept = { id, value: next };
        edits.pending -= 1;
        if (edits.pending > 0) return null;
        if (this.entries.get(key) === edits) this.entries.delete(key);
        return this.same(edits.showing, edits.kept.value) ? null : { from: edits.showing, to: edits.kept.value };
      },
    };
  }
}
