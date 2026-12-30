/** A live policy revokes an operation permanently, even if later re-enabled. */
export interface LivePolicy {
  enabled(): boolean;
  subscribe(listener: () => void): () => void;
}

type Gate = { policy: LivePolicy; denied: () => Error };
export type AbortableCall = ReturnType<typeof abortableCall>;

/** An operation bound to a policy that can be withdrawn while it runs. */
export const policyCall = (policy: LivePolicy, denied: () => Error, signal?: AbortSignal) =>
  abortableCall(signal, { policy, denied });

/** An operation that stops with its signal, even while it waits on work that ignores one. */
export function abortableCall(signal?: AbortSignal, gate?: Gate) {
  const controller = new AbortController();
  const check = () => {
    if (gate && !gate.policy.enabled()) controller.abort(gate.denied());
  };
  const abort = () => controller.abort(signal?.reason);
  const unsubscribe = gate?.policy.subscribe(check);
  signal?.addEventListener("abort", abort, { once: true });
  check();
  if (signal?.aborted) abort();
  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const onAbort = () => rejectAbort(controller.signal.reason);
  controller.signal.addEventListener("abort", onAbort, { once: true });
  if (controller.signal.aborted) onAbort();
  // Preflight can reject before the caller attaches its first operation.
  void aborted.catch(() => {});
  let disposed = false;
  return {
    signal: controller.signal,
    assertActive() {
      check();
      controller.signal.throwIfAborted();
    },
    async wait<T>(operation: Promise<T>): Promise<T> {
      // Even an already-settled result must not win against a stop or a revoked grant.
      // Attach the race first so a rejected operation is always observed.
      const result = Promise.race([operation, aborted]);
      check();
      if (controller.signal.aborted) {
        void result.catch(() => {}); // Superseded by the abort thrown next.
        controller.signal.throwIfAborted();
      }
      const value = await result;
      check();
      controller.signal.throwIfAborted();
      return value;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe?.();
      signal?.removeEventListener("abort", abort);
      controller.signal.removeEventListener("abort", onAbort);
    },
  };
}
