/**
 * Retrying assertions on locators, evaluated in the page until they hold or
 * time out: `await expect(app.getByRole("button", { name: "Import" })).toBeVisible()`.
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

export function expect(locator: Locator, options: AssertionOptions = {}): LocatorAssertions {
  return new LocatorAssertions(locator, false, options.timeout);
}
