/**
 * Writes of one aggregate (a book, say) that read its current state and
 * commit events derived from it run one after another in this process.
 *
 * A write such as "retitle this book" reads the book, works out what changes
 * and commits that; another edit of the same book made meanwhile does the
 * same. Run side by side, the later edit can read the book before the earlier
 * one committed (and decide nothing changes), or mint its events first (and
 * be overwritten by the older edit): the reader's last change would not be
 * the one the store keeps. Queued per aggregate, each write reads what every
 * earlier write of it left. Writes of different aggregates still run side by
 * side, and a failed write does not hold back the ones after it.
 *
 * A write that names several aggregates waits for each of their earlier
 * writes and holds them all. It registers synchronously, so writes never wait
 * on each other in a cycle. An operation must not start another ordered
 * write of an aggregate it holds and wait for it: that one waits for it.
 */
export type AggregateType = "book";

const tails = new Map<string, Promise<void>>();

export function inAggregateWriteOrder<T>(
  type: AggregateType,
  ids: Iterable<string>,
  operation: () => Promise<T>,
): Promise<T> {
  const keys = [...new Set([...ids].map((id) => `${type}:${id}`))];
  const earlier = keys.flatMap((key) => tails.get(key) ?? []);
  const result = (earlier.length ? Promise.all(earlier) : Promise.resolve()).then(operation);
  // The queue's tail only marks when this write is over. Its failure is not
  // dropped: `result` carries it to the caller, which reports it.
  const settled = result.then(
    () => {},
    () => {},
  );
  for (const key of keys) tails.set(key, settled);
  void settled.then(() => {
    for (const key of keys) if (tails.get(key) === settled) tails.delete(key);
  });
  return result;
}
