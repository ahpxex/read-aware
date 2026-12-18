/**
 * Selectors shared by the client and the page runtime. A selector is a chain
 * of steps; each step searches inside the elements the previous one matched
 * (through shadow roots, closed ones included), and a `frame` step continues
 * inside the documents of the matched iframes.
 *
 * The string form, used by the CLI, joins steps with ` >> `:
 *
 *   role=button[name="Import"]        role with accessible-name options
 *   text=Library  text="Library"      substring (case-insensitive) or exact text
 *   label=… placeholder=… title=… alt=… testid=…
 *   ref=e12                           an element from the latest snapshot
 *   css=.shelf  or  .shelf            CSS (the default)
 *   nth=0  nth=-1                     pick one match of the previous step
 *   frame                             enter the matched iframes
 *   visible=true                      keep visible (or hidden) matches only
 *   has-text="…"                      keep matches whose text contains it
 */

/** A string or a regular expression, serializable into the page. */
export type TextMatcher = string | { source: string; flags: string };

export type StepKind = "css" | "role" | "text" | "label" | "placeholder" | "title" | "alt" | "testid" | "ref";

export interface RoleOptions {
  name?: TextMatcher;
  exact?: boolean;
  checked?: boolean;
  pressed?: boolean;
  selected?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  level?: number;
  includeHidden?: boolean;
}

export type Step =
  | { kind: "css"; value: string }
  | { kind: "role"; value: string; options: RoleOptions }
  | { kind: "text" | "label" | "placeholder" | "title" | "alt"; value: TextMatcher; exact: boolean }
  | { kind: "testid" | "ref"; value: string }
  | { kind: "nth"; index: number }
  | { kind: "frame" }
  | { kind: "filter"; filter: Filter };

export interface Filter {
  hasText?: TextMatcher;
  hasNotText?: TextMatcher;
  has?: Step[];
  hasNot?: Step[];
  visible?: boolean;
}

export type Selector = Step[];

export function toMatcher(value: string | RegExp): TextMatcher {
  return typeof value === "string" ? value : { source: value.source, flags: value.flags };
}

const ROLE_BOOLEANS = ["checked", "pressed", "selected", "expanded", "disabled", "exact", "includeHidden"] as const;

/** Parses the string form above. Throws with the offending part on errors. */
export function parseSelector(input: string): Selector {
  const parts = splitChain(input.trim());
  if (parts.length === 0) throw new SyntaxError("Empty selector");
  return parts.map(parseStep);
}

function splitChain(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quote) {
      current += char;
      if (char === "\\" && i + 1 < input.length) current += input[++i];
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (input.startsWith(" >> ", i)) {
      parts.push(current.trim());
      current = "";
      i += 3;
      continue;
    }
    current += char;
  }
  if (quote) throw new SyntaxError(`Unterminated quote in selector: ${input}`);
  parts.push(current.trim());
  return parts.filter((part) => part.length > 0);
}

function parseStep(part: string): Step {
  if (part === "frame") return { kind: "frame" };
  const equals = part.indexOf("=");
  const prefix = equals > 0 ? part.slice(0, equals) : "";
  const body = equals > 0 ? part.slice(equals + 1) : "";
  switch (prefix) {
    case "css":
      return { kind: "css", value: body };
    case "role":
      return parseRole(body);
    case "text":
    case "label":
    case "placeholder":
    case "title":
    case "alt": {
      const { value, exact } = parseText(body);
      return { kind: prefix, value, exact };
    }
    case "testid":
    case "ref":
      return { kind: prefix, value: unquote(body) };
    case "nth": {
      const index = Number(body);
      if (!Number.isInteger(index)) throw new SyntaxError(`nth needs an integer: ${part}`);
      return { kind: "nth", index };
    }
    case "visible":
      if (body !== "true" && body !== "false") throw new SyntaxError(`visible needs true or false: ${part}`);
      return { kind: "filter", filter: { visible: body === "true" } };
    case "has-text":
      return { kind: "filter", filter: { hasText: parseText(body).value } };
    default:
      return { kind: "css", value: part };
  }
}

/** `"Exact"` is exact, `Loose` a substring, `/re/i` a regular expression. */
function parseText(body: string): { value: TextMatcher; exact: boolean } {
  const regex = /^\/(.*)\/([a-z]*)$/s.exec(body);
  if (regex) return { value: { source: regex[1], flags: regex[2] }, exact: false };
  if (isQuoted(body)) return { value: unquote(body), exact: true };
  return { value: body, exact: false };
}

function parseRole(body: string): Step {
  const bracket = body.indexOf("[");
  const role = (bracket === -1 ? body : body.slice(0, bracket)).trim();
  if (!/^[a-z]+$/.test(role)) throw new SyntaxError(`Invalid role: ${body}`);
  const options: RoleOptions = {};
  let rest = bracket === -1 ? "" : body.slice(bracket);
  while (rest.length > 0) {
    const match =
      /^\[\s*([a-zA-Z]+)\s*(?:=\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/(?:[^/\\]|\\.)*\/[a-z]*|[^\]]*?))?\s*\]/s.exec(
        rest,
      );
    if (!match) throw new SyntaxError(`Invalid role options: ${rest}`);
    const [whole, key, raw] = match;
    rest = rest.slice(whole.length);
    if (key === "name") {
      if (raw === undefined) throw new SyntaxError("name needs a value");
      const { value, exact } = parseText(raw);
      options.name = value;
      if (exact) options.exact = true;
    } else if (key === "level") {
      options.level = Number(raw);
      if (!Number.isInteger(options.level)) throw new SyntaxError(`level needs an integer: ${raw}`);
    } else if ((ROLE_BOOLEANS as readonly string[]).includes(key)) {
      const value = raw === undefined || raw === "true" ? true : raw === "false" ? false : null;
      if (value === null) throw new SyntaxError(`${key} needs true or false`);
      options[key as (typeof ROLE_BOOLEANS)[number]] = value;
    } else {
      throw new SyntaxError(`Unknown role option: ${key}`);
    }
  }
  return { kind: "role", value: role, options };
}

function isQuoted(value: string): boolean {
  return value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0];
}

function unquote(value: string): string {
  if (!isQuoted(value)) return value;
  return value.slice(1, -1).replace(/\\(.)/g, "$1");
}

/** A readable form of a selector for error messages. */
export function describeSelector(selector: Selector): string {
  return selector.map(describeStep).join(" >> ");
}

function describeStep(step: Step): string {
  const text = (value: TextMatcher, exact = false) =>
    typeof value === "string" ? (exact ? JSON.stringify(value) : value) : `/${value.source}/${value.flags}`;
  switch (step.kind) {
    case "css":
      return step.value;
    case "role": {
      const options = Object.entries(step.options)
        .filter(([key]) => key !== "exact")
        .map(([key, value]) =>
          key === "name" ? `[name=${text(value as TextMatcher, step.options.exact)}]` : `[${key}=${String(value)}]`,
        )
        .join("");
      return `role=${step.value}${options}`;
    }
    case "text":
    case "label":
    case "placeholder":
    case "title":
    case "alt":
      return `${step.kind}=${text(step.value, step.exact)}`;
    case "testid":
    case "ref":
      return `${step.kind}=${step.value}`;
    case "nth":
      return `nth=${step.index}`;
    case "frame":
      return "frame";
    case "filter": {
      const { hasText, hasNotText, has, hasNot, visible } = step.filter;
      const parts: string[] = [];
      if (hasText !== undefined) parts.push(`has-text=${text(hasText)}`);
      if (hasNotText !== undefined) parts.push(`has-not-text=${text(hasNotText)}`);
      if (has) parts.push(`has=(${describeSelector(has)})`);
      if (hasNot) parts.push(`has-not=(${describeSelector(hasNot)})`);
      if (visible !== undefined) parts.push(`visible=${visible}`);
      return parts.join(" >> ");
    }
  }
}
