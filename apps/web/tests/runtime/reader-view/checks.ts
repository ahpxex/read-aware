/** What the reader view tests state and wait for. */
import { configure, waitFor } from "storybook/test";

// A failure names what was looked for, without the whole page after it.
configure({ asyncUtilTimeout: 5000, getElementError: (message) => new Error(message ?? "Not found") });

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function equal(actual: unknown, expected: unknown, what: string): void {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`);
}

/** `check`, retried until it stops throwing. */
export async function until<T>(check: () => T | Promise<T>, timeout = 8000): Promise<T> {
  // The failure alone: a page of rendered DOM in a report hides it.
  return waitFor(check, { timeout, interval: 16, onTimeout: (error) => error });
}

/**
 * Time in which something that must not happen would have: longer than the
 * reader's own delays (its double-click guard is the longest, 250 ms). For
 * waiting on something that does happen, use `until`.
 */
export async function quiet(ms = 400): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
