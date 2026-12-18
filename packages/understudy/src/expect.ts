/**
 * Retrying assertions on locators, evaluated in the page until they hold or
 * time out: `await expect(app.getByRole("button", { name: "Import" })).toBeVisible()`,
 * and on blocks of other checks: `await expect(async () => { … }).toPass()`.
 * This is separate from bun:test's `expect`, which checks plain values once.
 */
import type { Locator } from "./locator";
import type { Assertion } from "./protocol";
import { toMatcher } from "./selector";

export interface AssertionOptions {
  timeout?: number;
}

export class LocatorAssertions {
  constructor(
    readonly locator: Locator,
    readonly negated: boolean,
    readonly timeout?: number,
  ) {}

  /** The same assertions, negated. */
  get not(): LocatorAssertions {
    return new LocatorAssertions(this.locator, !this.negated, this.timeout);
  }

  async #assert(assertion: Assertion, options?: AssertionOptions, not = this.negated): Promise<void> {
    await this.locator.app.run({
      op: "expect",
      selector: this.locator.selector,
      assertion,
      not,
      timeout: options?.timeout ?? this.timeout ?? this.locator.app.defaultTimeout,
    });
  }

  toBeVisible(options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "visible" }, options);
  }

  /** Not visible, or not in the page at all. */
  toBeHidden(options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "hidden" }, options);
  }

  toBeAttached(options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "attached" }, options);
  }

  toBeEnabled(options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "enabled" }, options);
  }

  toBeDisabled(options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "enabled" }, options, !this.negated);
  }

  toBeChecked(options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "checked" }, options);
  }

  toBeFocused(options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "focused" }, options);
  }

  toBeEditable(options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "editable" }, options);
  }

  /** Partly on screen: not clipped away by scrolling containers, frames or the window. */
  toBeInViewport(options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "inViewport" }, options);
  }

  toHaveCount(expected: number, options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "count", expected }, options);
  }

  /** The whole rendered text, whitespace-normalized; a string must match exactly. */
  toHaveText(expected: string | RegExp, options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "text", expected: toMatcher(expected), contains: false }, options);
  }

  /** A case-sensitive substring of the rendered text, or a regex match. */
  toContainText(expected: string | RegExp, options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "text", expected: toMatcher(expected), contains: true }, options);
  }

  toHaveValue(expected: string | RegExp, options?: AssertionOptions): Promise<void> {
    return this.#assert({ type: "value", expected: toMatcher(expected) }, options);
  }

  /** With `expected` omitted, only that the attribute is present. */
  toHaveAttribute(name: string, expected?: string | RegExp, options?: AssertionOptions): Promise<void> {
    return this.#assert(
      { type: "attribute", name, expected: expected === undefined ? { source: "", flags: "" } : toMatcher(expected) },
      options,
    );
  }
}

/** Default limit of `toPass`, as of locator assertions. */
const DEFAULT_PASS_TIMEOUT = 10_000;
/** Pauses between `toPass` attempts; the last one repeats. */
const PASS_INTERVALS = [50, 100, 250, 500, 1_000];

export class BlockAssertions {
  constructor(
    readonly block: () => unknown,
    readonly timeout?: number,
  ) {}

  /**
   * Runs the block until it completes without throwing, for checks that read
   * values (a computed style, an invoked command's result) rather than
   * elements. Rejects with the last failure once the timeout passes.
   */
  async toPass(options: AssertionOptions & { intervals?: number[] } = {}): Promise<void> {
    const timeout = options.timeout ?? this.timeout ?? DEFAULT_PASS_TIMEOUT;
    const intervals = options.intervals ?? PASS_INTERVALS;
    const deadline = Date.now() + timeout;
    for (let attempt = 0; ; attempt++) {
      try {
        await this.block();
        return;
      } catch (error) {
        const pause = intervals[Math.min(attempt, intervals.length - 1)];
        if (Date.now() + pause > deadline) {
          throw new Error(`toPass: still failing after ${timeout} ms`, { cause: error });
        }
        await Bun.sleep(pause);
      }
    }
  }
}

export function expect(locator: Locator, options?: AssertionOptions): LocatorAssertions;
export function expect(block: () => unknown, options?: AssertionOptions): BlockAssertions;
export function expect(
  subject: Locator | (() => unknown),
  options: AssertionOptions = {},
): LocatorAssertions | BlockAssertions {
  if (typeof subject === "function") return new BlockAssertions(subject, options.timeout);
  return new LocatorAssertions(subject, false, options.timeout);
}
