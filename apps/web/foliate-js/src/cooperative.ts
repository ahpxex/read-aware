let channel: MessageChannel | undefined;
const waiters: (() => void)[] = [];
const message = () =>
  new Promise<void>((resolve) => {
    if (!channel) {
      channel = new MessageChannel();
      channel.port1.onmessage = () => waiters.shift()?.();
    }
    waiters.push(resolve);
    channel.port2.postMessage(null);
  });

/**
 * Yield to the event loop until timers that are due have run. The timer is
 * set from a message task, never from inside another timer: WebKit clamps a
 * hidden or occluded window's nested timers to one a second once they do
 * work, so a chain of `setTimeout(0)` scans one slice a second whenever the
 * window is behind another one. Measured in the desktop webview with the
 * window occluded, 8 ms slices advanced once a second through nested timers
 * and every 8.1 ms through this hop. Waiting on a real timer, not only a
 * message, keeps timers from being starved where messages run first (Bun).
 */
export const yieldTask = (): Promise<void> =>
  message().then(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

/** Run for a slice of about 8 ms, then yield before the next slice. */
export function cooperativeCheckpoint(signal?: AbortSignal): () => Promise<void> | undefined {
  let deadline = performance.now() + 8;
  return () => {
    signal?.throwIfAborted();
    if (performance.now() < deadline) return;
    return yieldTask().then(() => {
      signal?.throwIfAborted();
      deadline = performance.now() + 8;
    });
  };
}
