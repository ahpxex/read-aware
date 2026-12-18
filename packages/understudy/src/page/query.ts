/** Resolves selectors (../selector.ts) to elements in the composed tree. */
import type { Filter, RoleOptions, Selector, Step, TextMatcher } from "../selector";
import { accessibleName, ariaStates, isHiddenForAria, roleOf } from "./aria";
import {
  composedContains,
  composedParent,
  composedText,
  descendants,
  frameDocument,
  isVisible,
  normalizeText,
} from "./dom";

export class SelectorError extends Error {}

type Scope = Document | Element;

/** Elements of the latest snapshot, by ref. */
export const refs = new Map<string, WeakRef<Element>>();

interface Context {
  text: Map<Node, string>;
}

export function resolve(selector: Selector, scopes: Scope[] = [document]): Element[] {
  const context: Context = { text: new Map() };
  let current: Scope[] = scopes;
  for (const step of selector) current = applyStep(step, current, context);
  return current.filter((scope): scope is Element => scope.nodeType === Node.ELEMENT_NODE);
}

function applyStep(step: Step, scopes: Scope[], context: Context): Scope[] {
  switch (step.kind) {
    case "nth": {
      const index = step.index < 0 ? scopes.length + step.index : step.index;
      return index >= 0 && index < scopes.length ? [scopes[index]] : [];
    }
    case "frame":
      return scopes.map((scope) => {
        if (scope.nodeType !== Node.ELEMENT_NODE || !["iframe", "frame"].includes((scope as Element).localName)) {
          throw new SelectorError("`frame` must follow a step that matches iframes");
        }
        const doc = frameDocument(scope as Element);
        if (!doc) throw new SelectorError("The frame's document is not accessible (cross-origin or not loaded)");
        return doc;
      });
    case "filter":
      return scopes.filter(
        (scope) => scope.nodeType === Node.ELEMENT_NODE && passes(scope as Element, step.filter, context),
      );
    case "ref": {
      const element = refs.get(step.value)?.deref();
      if (!element || !element.isConnected) return [];
      return scopes.some(
        (scope) => scope === element.ownerDocument || (scope as Element) === element || within(scope, element),
      )
        ? [element]
        : [];
    }
    default: {
      const found = new Set<Element>();
      for (const scope of scopes) for (const element of match(step, scope, context)) found.add(element);
      return Array.from(found);
    }
  }
}

function within(scope: Scope, element: Element): boolean {
  return scope.nodeType === Node.ELEMENT_NODE && scope !== element && composedContains(scope as Element, element);
}

function match(step: Step, scope: Scope, context: Context): Element[] {
  const candidates = descendants(scope);
  switch (step.kind) {
    case "css":
      try {
        return candidates.filter((element) => element.matches(step.value));
      } catch {
        throw new SelectorError(`Invalid CSS selector: ${step.value}`);
      }
    case "testid":
      return candidates.filter((element) => element.getAttribute("data-testid") === step.value);
    case "role":
      return candidates.filter((element) => roleMatches(element, step.value, step.options));
    case "text":
      return smallest(
        candidates.filter((element) => {
          const tag = element.localName;
          if (tag === "script" || tag === "style" || tag === "noscript" || tag === "template" || tag === "head")
            return false;
          return textMatches(composedText(element, context.text), step.value, step.exact);
        }),
      );
    case "label":
      return candidates.filter((element) => {
        const name = labelText(element);
        return name !== null && textMatches(name, step.value, step.exact);
      });
    case "placeholder":
    case "title":
    case "alt":
      return candidates.filter((element) => {
        const value = element.getAttribute(step.kind);
        return value !== null && textMatches(value, step.value, step.exact);
      });
    default:
      return [];
  }
}

/** Keeps matches that contain no other match: the innermost text holders. */
function smallest(elements: Element[]): Element[] {
  const matched = new Set(elements);
  const covering = new Set<Element>();
  for (const element of elements) {
    for (let parent = composedParent(element); parent; parent = composedParent(parent)) {
      if (covering.has(parent)) break;
      covering.add(parent);
    }
  }
  return elements.filter((element) => matched.has(element) && !covering.has(element));
}

/** The text a label engine matches: aria-labelledby, aria-label or `<label>`s. */
function labelText(element: Element): string | null {
  if (element.hasAttribute("aria-labelledby") || element.hasAttribute("aria-label")) return accessibleName(element);
  const labels = (element as HTMLInputElement).labels;
  if (labels && labels.length > 0) {
    return normalizeText(
      Array.from(labels)
        .map((label) => composedText(label))
        .join(" "),
    );
  }
  return null;
}

function roleMatches(element: Element, role: string, options: RoleOptions): boolean {
  if (roleOf(element) !== role) return false;
  if (!options.includeHidden && isHiddenForAria(element)) return false;
  if (options.name !== undefined && !textMatches(accessibleName(element), options.name, options.exact ?? false)) {
    return false;
  }
  const states = ariaStates(element, role);
  if (options.checked !== undefined && (states.checked === true) !== options.checked) return false;
  if (options.pressed !== undefined && (states.pressed === true) !== options.pressed) return false;
  if (options.selected !== undefined && (states.selected === true) !== options.selected) return false;
  if (options.expanded !== undefined && (states.expanded === true) !== options.expanded) return false;
  if (options.disabled !== undefined && (states.disabled === true) !== options.disabled) return false;
  if (options.level !== undefined && states.level !== options.level) return false;
  return true;
}

function passes(element: Element, filter: Filter, context: Context): boolean {
  if (filter.visible !== undefined && isVisible(element) !== filter.visible) return false;
  if (filter.hasText !== undefined && !textMatches(composedText(element, context.text), filter.hasText, false))
    return false;
  if (filter.hasNotText !== undefined && textMatches(composedText(element, context.text), filter.hasNotText, false)) {
    return false;
  }
  if (filter.has && resolve(filter.has, [element]).length === 0) return false;
  if (filter.hasNot && resolve(filter.hasNot, [element]).length > 0) return false;
  return true;
}

/** Strings match case-insensitively as substrings, or exactly; regexes test. */
export function textMatches(actual: string, expected: TextMatcher, exact: boolean): boolean {
  const text = normalizeText(actual);
  if (typeof expected !== "string") return new RegExp(expected.source, expected.flags).test(text);
  const wanted = normalizeText(expected);
  return exact ? text === wanted : text.toLowerCase().includes(wanted.toLowerCase());
}
