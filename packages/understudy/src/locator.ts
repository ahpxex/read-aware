/**
 * Locators: lazy element queries resolved in the page on every use, with
 * actions that wait until their element is attached, visible, stable, enabled
 * and the one under the pointer. A locator that matches several elements is
 * an error for actions; narrow it, or pick one with `first`, `last` or `nth`.
 */
import type { App } from "./app";
import type { Action, BoundingBox, MouseButton, Point, Read, WaitState } from "./protocol";
import { describeSelector, parseSelector, type RoleOptions, type Selector, type Step, toMatcher } from "./selector";

export interface TextLocatorOptions {
  /** Match the whole text, case-sensitively; otherwise a case-insensitive substring. */
  exact?: boolean;
}

export interface RoleLocatorOptions extends Omit<RoleOptions, "name"> {
  name?: string | RegExp;
}

export interface ActionOptions {
  timeout?: number;
  /** Skip the visibility, stability, enabled and pointer checks. */
  force?: boolean;
}

export interface ClickOptions extends ActionOptions {
  clickCount?: number;
  /** The mouse button; `right` opens a context menu. Left by default. */
  button?: MouseButton;
  /** `Shift`, `Control`, `Alt`, `Meta` or `ControlOrMeta`. */
  modifiers?: string[];
  /** Relative to the element's top-left corner; the center by default. */
  position?: Point;
}

export interface FilterOptions {
  hasText?: string | RegExp;
  hasNotText?: string | RegExp;
  has?: Locator;
  hasNot?: Locator;
  visible?: boolean;
}

export class Locator {
  constructor(
    readonly app: App,
    readonly selector: Selector,
  ) {}

  toString(): string {
    return describeSelector(this.selector);
  }

  #then(...steps: Step[]): Locator {
    return new Locator(this.app, [...this.selector, ...steps]);
  }

  /** Elements inside this locator's matches. */
  locator(selector: string | Locator): Locator {
    return this.#then(...(typeof selector === "string" ? parseSelector(selector) : selector.selector));
  }

  getByRole(role: string, options: RoleLocatorOptions = {}): Locator {
    const { name, ...rest } = options;
    return this.#then({
      kind: "role",
      value: role,
      options: { ...rest, ...(name === undefined ? {} : { name: toMatcher(name) }) },
    });
  }

  getByText(text: string | RegExp, options: TextLocatorOptions = {}): Locator {
    return this.#then({ kind: "text", value: toMatcher(text), exact: options.exact ?? false });
  }

  getByLabel(text: string | RegExp, options: TextLocatorOptions = {}): Locator {
    return this.#then({ kind: "label", value: toMatcher(text), exact: options.exact ?? false });
  }

  getByPlaceholder(text: string | RegExp, options: TextLocatorOptions = {}): Locator {
    return this.#then({ kind: "placeholder", value: toMatcher(text), exact: options.exact ?? false });
  }

  getByTitle(text: string | RegExp, options: TextLocatorOptions = {}): Locator {
    return this.#then({ kind: "title", value: toMatcher(text), exact: options.exact ?? false });
  }

  getByAltText(text: string | RegExp, options: TextLocatorOptions = {}): Locator {
    return this.#then({ kind: "alt", value: toMatcher(text), exact: options.exact ?? false });
  }

  getByTestId(id: string): Locator {
    return this.#then({ kind: "testid", value: id });
  }

  /** The documents of the matched iframes, for locating inside them. */
  frame(): Locator {
    return this.#then({ kind: "frame" });
  }

  nth(index: number): Locator {
    return this.#then({ kind: "nth", index });
  }

  first(): Locator {
    return this.nth(0);
  }

  last(): Locator {
    return this.nth(-1);
  }

  filter(options: FilterOptions): Locator {
    return this.#then({
      kind: "filter",
      filter: {
        hasText: options.hasText === undefined ? undefined : toMatcher(options.hasText),
        hasNotText: options.hasNotText === undefined ? undefined : toMatcher(options.hasNotText),
        has: options.has?.selector,
        hasNot: options.hasNot?.selector,
        visible: options.visible,
      },
    });
  }

  #timeout(options?: { timeout?: number }): number {
    return options?.timeout ?? this.app.defaultTimeout;
  }

  async #act(action: Action, options: ActionOptions = {}): Promise<unknown> {
    return this.app.run({
      op: "act",
      selector: this.selector,
      action,
      timeout: this.#timeout(options),
      force: options.force,
    });
  }

  async click(options: ClickOptions = {}): Promise<void> {
    await this.#act(
      {
        type: "click",
        clickCount: options.clickCount,
        button: options.button,
        modifiers: options.modifiers,
        position: options.position,
      },
      options,
    );
  }

  async dblclick(options: Omit<ClickOptions, "clickCount"> = {}): Promise<void> {
    await this.click({ ...options, clickCount: 2 });
  }

  async hover(options: ActionOptions & { position?: Point } = {}): Promise<void> {
    await this.#act({ type: "hover", position: options.position }, options);
  }

  /**
   * Selects the element's text, or the first occurrence of `text` in it
   * (whitespace collapsed), as dragging the mouse across it would: pointer
   * and mouse events at both ends around the selection itself.
   */
  async selectText(options: ActionOptions & { text?: string } = {}): Promise<void> {
    await this.#act({ type: "selectText", text: options.text }, options);
  }

  /** Replaces the value of an input, textarea or contenteditable region. */
  async fill(value: string, options: ActionOptions = {}): Promise<void> {
    await this.#act({ type: "fill", value }, options);
  }

  /** Focuses the element and types text one key at a time. */
  async pressSequentially(text: string, options: ActionOptions = {}): Promise<void> {
    await this.#act({ type: "type", text }, options);
  }

  /** Focuses the element and presses a key or chord. */
  async press(key: string, options: ActionOptions = {}): Promise<void> {
    await this.#act({ type: "press", key }, options);
  }

  async setChecked(checked: boolean, options: ActionOptions = {}): Promise<void> {
    await this.#act({ type: "check", checked }, options);
  }

  check(options: ActionOptions = {}): Promise<void> {
    return this.setChecked(true, options);
  }

  uncheck(options: ActionOptions = {}): Promise<void> {
    return this.setChecked(false, options);
  }

  /** Selects options of a native `<select>` by value, label or text. */
  async selectOption(values: string | string[], options: ActionOptions = {}): Promise<string[]> {
    return (await this.#act(
      { type: "selectOption", values: Array.isArray(values) ? values : [values] },
      options,
    )) as string[];
  }

  async focus(options: ActionOptions = {}): Promise<void> {
    await this.#act({ type: "focus" }, options);
  }

  async blur(options: ActionOptions = {}): Promise<void> {
    await this.#act({ type: "blur" }, options);
  }

  async scrollIntoViewIfNeeded(options: ActionOptions = {}): Promise<void> {
    await this.#act({ type: "scrollIntoView" }, options);
  }

  /**
   * Runs `fn` in the page with the element and a JSON-serializable argument,
   * once the element is attached, and returns its JSON-serializable result.
   * `fn` is sent as source: it cannot use variables from the test's scope.
   */
  async evaluate<R, A = undefined>(
    fn: (element: Element, arg: A) => R | Promise<R>,
    arg?: A,
    options: { timeout?: number } = {},
  ): Promise<Awaited<R>> {
    return (await this.app.run(
      { op: "evaluate", selector: this.selector, arg: arg ?? null, timeout: this.#timeout(options) },
      fn,
    )) as Awaited<R>;
  }

  /** Dispatches a CustomEvent; returns false when a listener cancelled it. */
  async dispatchEvent(
    event: string,
    init: Record<string, unknown> = {},
    options: ActionOptions = {},
  ): Promise<boolean> {
    return (await this.#act({ type: "dispatchEvent", event, init }, options)) as boolean;
  }

  /** Waits until the element reaches a state: attached, detached, visible (default) or hidden. */
  async waitFor(options: { state?: WaitState; timeout?: number } = {}): Promise<void> {
    await this.app.run({
      op: "wait",
      selector: this.selector,
      state: options.state ?? "visible",
      timeout: this.#timeout(options),
    });
  }

  /** The number of matches now, without waiting. */
  count(): Promise<number> {
    return this.app.run({ op: "count", selector: this.selector });
  }

  #read<T>(read: Read, options?: { timeout?: number }): Promise<T> {
    return this.app.run({ op: "read", selector: this.selector, read, timeout: this.#timeout(options) });
  }

  textContent(options?: { timeout?: number }): Promise<string> {
    return this.#read({ type: "textContent" }, options);
  }

  innerText(options?: { timeout?: number }): Promise<string> {
    return this.#read({ type: "innerText" }, options);
  }

  inputValue(options?: { timeout?: number }): Promise<string> {
    return this.#read({ type: "inputValue" }, options);
  }

  getAttribute(name: string, options?: { timeout?: number }): Promise<string | null> {
    return this.#read({ type: "attribute", name }, options);
  }

  /** In top-level viewport coordinates; null when not visible. */
  boundingBox(options?: { timeout?: number }): Promise<BoundingBox | null> {
    return this.#read({ type: "boundingBox" }, options);
  }

  allInnerTexts(): Promise<string[]> {
    return this.#read({ type: "allInnerTexts" });
  }

  /** Whether the locator's element is visible now, without waiting. */
  isVisible(): Promise<boolean> {
    return this.#read({ type: "isVisible" });
  }

  isEnabled(options?: { timeout?: number }): Promise<boolean> {
    return this.#read({ type: "isEnabled" }, options);
  }

  isChecked(options?: { timeout?: number }): Promise<boolean> {
    return this.#read({ type: "isChecked" }, options);
  }

  isEditable(options?: { timeout?: number }): Promise<boolean> {
    return this.#read({ type: "isEditable" }, options);
  }

  /** Element, role, accessible name, visibility and box, for debugging. */
  describe(options?: { timeout?: number }): Promise<{
    element: string;
    role: string | null;
    name: string;
    visible: boolean;
    box: BoundingBox | null;
  }> {
    return this.#read({ type: "describe" }, options);
  }

  /** An ARIA snapshot of this element's subtree. */
  snapshot(options: { timeout?: number; maxLines?: number } = {}): Promise<string> {
    return this.app.snapshot({ ...options, selector: this.selector });
  }
}
