/**
 * ARIA roles, accessible names and states, following the parts of HTML-AAM
 * and accname 1.2 that locators and snapshots need. Hidden content (display
 * none, visibility hidden, aria-hidden, inert) is not part of the tree.
 */
import { composedChildren, composedParent, isDisabled, isElement, isHiddenByStyle, normalizeText } from "./dom";

const LANDMARK_SCOPES = new Set(["article", "aside", "main", "nav", "section"]);
const INPUT_ROLES: Record<string, string> = {
  button: "button",
  image: "button",
  reset: "button",
  submit: "button",
  checkbox: "checkbox",
  radio: "radio",
  range: "slider",
  number: "spinbutton",
  search: "searchbox",
  email: "textbox",
  tel: "textbox",
  text: "textbox",
  url: "textbox",
};
const TAG_ROLES: Record<string, string> = {
  article: "article",
  aside: "complementary",
  button: "button",
  datalist: "listbox",
  details: "group",
  dialog: "dialog",
  fieldset: "group",
  figure: "figure",
  form: "form",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
  hr: "separator",
  li: "listitem",
  main: "main",
  menu: "list",
  meter: "meter",
  nav: "navigation",
  ol: "list",
  optgroup: "group",
  option: "option",
  output: "status",
  p: "paragraph",
  progress: "progressbar",
  summary: "button",
  table: "table",
  tbody: "rowgroup",
  td: "cell",
  textarea: "textbox",
  tfoot: "rowgroup",
  th: "columnheader",
  thead: "rowgroup",
  tr: "row",
  ul: "list",
};
/** Roles without semantics of their own. */
const GENERIC = new Set(["generic", "none", "presentation"]);
/** Roles whose name comes from their content (accname 1.2, step 2F). */
const NAME_FROM_CONTENT = new Set([
  "button",
  "cell",
  "checkbox",
  "columnheader",
  "gridcell",
  "heading",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "row",
  "rowheader",
  "switch",
  "tab",
  "tooltip",
  "treeitem",
]);

export function implicitRole(element: Element): string | null {
  const tag = element.localName;
  switch (tag) {
    case "a":
    case "area":
      return element.hasAttribute("href") ? "link" : null;
    case "img":
      return element.getAttribute("alt") === "" ? "presentation" : "img";
    case "input": {
      const input = element as HTMLInputElement;
      const type = (input.getAttribute("type") ?? "text").toLowerCase();
      // A password field has no role in HTML-AAM, but browsers expose it as a
      // text box, and a test finds it by its label like any other field.
      if (type === "hidden" || type === "file" || type === "color") return null;
      if (element.hasAttribute("list") && ["text", "search", "email", "tel", "url"].includes(type)) return "combobox";
      return INPUT_ROLES[type] ?? "textbox";
    }
    case "select": {
      const select = element as HTMLSelectElement;
      return select.multiple || select.size > 1 ? "listbox" : "combobox";
    }
    case "header":
    case "footer": {
      for (let parent = composedParent(element); parent; parent = composedParent(parent)) {
        if (LANDMARK_SCOPES.has(parent.localName)) return null;
      }
      return tag === "header" ? "banner" : "contentinfo";
    }
    case "section":
      return element.hasAttribute("aria-label") || element.hasAttribute("aria-labelledby") ? "region" : null;
    case "svg":
      return "img";
    default:
      return TAG_ROLES[tag] ?? null;
  }
}

export function roleOf(element: Element): string | null {
  const explicit = element.getAttribute("role")?.trim().split(/\s+/)[0];
  if (explicit) return explicit;
  return implicitRole(element);
}

/** Excluded from the accessibility tree. */
export function isHiddenForAria(element: Element): boolean {
  for (let current: Element | null = element; current; current = composedParent(current)) {
    if (current.getAttribute("aria-hidden") === "true" || current.hasAttribute("inert")) return true;
  }
  return isHiddenByStyle(element);
}

function byIds(element: Element, ids: string): Element[] {
  const root = element.getRootNode() as Document | ShadowRoot;
  return ids
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => root.getElementById?.(id) ?? element.ownerDocument.getElementById(id))
    .filter((target): target is HTMLElement => target !== null);
}

/** The accessible name of `element`. */
export function accessibleName(element: Element): string {
  return normalizeText(nameOf(element, new Set(), false));
}

function nameOf(element: Element, visited: Set<Element>, inReference: boolean): string {
  if (visited.has(element)) return "";
  visited.add(element);
  if (!inReference && isHiddenForAria(element)) return "";
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy && !inReference) {
    const text = byIds(element, labelledBy)
      .map((target) => nameOf(target, visited, true))
      .join(" ");
    if (normalizeText(text)) return text;
  }
  const label = element.getAttribute("aria-label");
  if (label && normalizeText(label)) return label;
  const tag = element.localName;
  if (tag === "input" || tag === "textarea" || tag === "select") {
    const input = element as HTMLInputElement;
    const type = (input.getAttribute("type") ?? "").toLowerCase();
    if (type === "button" || type === "submit" || type === "reset") {
      return input.value || (type === "submit" ? "Submit" : type === "reset" ? "Reset" : "");
    }
    if (type === "image") return input.alt || input.getAttribute("title") || "Submit";
    const labels = Array.from(input.labels ?? [])
      .map((labelElement) => contentText(labelElement, element))
      .join(" ");
    if (normalizeText(labels)) return labels;
    return element.getAttribute("title") ?? element.getAttribute("placeholder") ?? "";
  }
  if (tag === "img" || tag === "area") {
    const alt = element.getAttribute("alt");
    if (alt) return alt;
  }
  if (tag === "svg") {
    const title = Array.from(element.children).find((child) => child.localName === "title");
    if (title?.textContent) return title.textContent;
  }
  const caption = { fieldset: "legend", figure: "figcaption", table: "caption" }[tag];
  if (caption) {
    const child = Array.from(element.children).find((candidate) => candidate.localName === caption);
    if (child) return contentText(child, null);
  }
  const role = roleOf(element);
  if (inReference || (role && NAME_FROM_CONTENT.has(role))) {
    const text = contentText(element, null);
    if (normalizeText(text)) return text;
  }
  return element.getAttribute("title") ?? "";
}

/** Name from content: rendered text, with nested elements contributing their names. */
function contentText(element: Element, skip: Element | null): string {
  let text = "";
  for (const child of composedChildren(element)) {
    if (child.nodeType === Node.TEXT_NODE) {
      text += (child as Text).data;
    } else if (isElement(child) && child !== skip) {
      if (isHiddenForAria(child)) continue;
      const tag = child.localName;
      if (tag === "script" || tag === "style" || tag === "template") continue;
      const own = child.getAttribute("aria-label") || (tag === "img" ? child.getAttribute("alt") : null);
      const inline = isInline(child) ? "" : " ";
      text += inline + (own ?? contentText(child, skip)) + inline;
    }
  }
  return text;
}

function isInline(element: Element): boolean {
  const display = element.ownerDocument.defaultView?.getComputedStyle(element).display ?? "inline";
  return display.startsWith("inline") || display === "contents";
}

export interface AriaStates {
  checked?: boolean | "mixed";
  pressed?: boolean | "mixed";
  selected?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  level?: number;
}

function tristate(value: string | null): boolean | "mixed" | undefined {
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "mixed") return "mixed";
  return undefined;
}

export function ariaStates(element: Element, role: string | null): AriaStates {
  const states: AriaStates = {};
  const tag = element.localName;
  if (tag === "input" && (role === "checkbox" || role === "radio" || role === "switch")) {
    const input = element as HTMLInputElement;
    states.checked = input.indeterminate ? "mixed" : input.checked;
  } else {
    const checked = tristate(element.getAttribute("aria-checked"));
    if (checked !== undefined) states.checked = checked;
  }
  const pressed = tristate(element.getAttribute("aria-pressed"));
  if (pressed !== undefined) states.pressed = pressed;
  if (tag === "option") states.selected = (element as HTMLOptionElement).selected;
  const selected = element.getAttribute("aria-selected");
  if (selected !== null) states.selected = selected === "true";
  const expanded = element.getAttribute("aria-expanded");
  if (expanded !== null) states.expanded = expanded === "true";
  if (isDisabled(element)) states.disabled = true;
  if (role === "heading") {
    const level = Number(element.getAttribute("aria-level") ?? /^h([1-6])$/.exec(tag)?.[1]);
    if (Number.isInteger(level)) states.level = level;
  }
  return states;
}

export function isGenericRole(role: string | null): boolean {
  return role === null || GENERIC.has(role);
}

export function nameFromContent(role: string): boolean {
  return NAME_FROM_CONTENT.has(role);
}
