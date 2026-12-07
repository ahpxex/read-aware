/**
 * CSS nesting detector for stylesheets that reach the webview without passing
 * through Vite's CSS pipeline (issue #59).
 *
 * Vite lowers nesting in the app's own stylesheets to the build target, but
 * the foliate runtime is served as-is: vendored `.css` files and CSS written
 * inside engine source strings (`<style>` templates, `replaceSync`) arrive in
 * the webview verbatim. Chrome before 112 — the frozen system WebView of
 * Android e-readers and tablets without Google Play — drops every nested rule.
 * PDF.js's text layer then lost the rules that make its spans transparent and
 * absolutely positioned, and the whole page text was painted over the page.
 *
 * The scanner is a small tokenizer, not a CSS parser: it tracks comments,
 * strings and braces, and reports every block opened while the innermost open
 * block is a style rule. That is exactly what nesting is — a nested style rule
 * or a nested conditional group rule (`@media`, `@container`, `@supports`).
 * Blocks inside at-rules (`@media { .a {} }`, `@keyframes { from {} }`) are
 * ordinary top-level CSS.
 */

export type NestedRule = { line: number; selector: string; parent: string };

type Block = { kind: "style" | "at"; prelude: string };

export function findNestedRules(css: string): NestedRule[] {
  const found: NestedRule[] = [];
  const open: Block[] = [];
  let prelude = "";
  let line = 1;
  for (let i = 0; i < css.length; i += 1) {
    const char = css[i]!;
    if (char === "\n") line += 1;
    if (char === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      const stop = end === -1 ? css.length : end + 2;
      for (let j = i; j < stop; j += 1) if (css[j] === "\n") line += 1;
      i = stop - 1;
      continue;
    }
    if (char === '"' || char === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== char) {
        if (css[j] === "\\") j += 1;
        if (css[j] === "\n") line += 1;
        j += 1;
      }
      prelude += css.slice(i, j + 1);
      i = j;
      continue;
    }
    if (char === "{") {
      const text = prelude.trim().replace(/\s+/g, " ");
      const parent = open.at(-1);
      if (parent?.kind === "style") found.push({ line, selector: text, parent: parent.prelude });
      open.push({ kind: text.startsWith("@") ? "at" : "style", prelude: text });
      prelude = "";
    } else if (char === "}") {
      open.pop();
      prelude = "";
    } else if (char === ";") {
      prelude = "";
    } else {
      prelude += char;
    }
  }
  return found;
}

/**
 * The stylesheets embedded in a source string: the bodies of its `<style>`
 * elements, or the string itself when it is a bare stylesheet (the argument of
 * `replaceSync`, a `<style>`'s `textContent`). `substitution` stands in for
 * each `${…}` of a template, so interpolated values never read as braces.
 */
export function embeddedStylesheets(text: string): string[] {
  const styles = [...text.matchAll(/<style\b[^>]*>([\s\S]*?)(?:<\/style>|$)/gi)].map((match) => match[1]!);
  if (styles.length) return styles;
  return looksLikeStylesheet(text) ? [text] : [];
}

/** A bare stylesheet opens with a CSS at-rule, or with a selector whose block
 * holds a `property: value` declaration — not with prose, JSON or code. */
const looksLikeStylesheet = (text: string): boolean => {
  const body = text.replace(/^\s*(?:\/\*[\s\S]*?\*\/\s*)*/, "");
  if (
    /^@(?:media|supports|container|layer|scope|font-face|font-feature-values|keyframes|page|property|import|charset|namespace)\b/.test(
      body,
    )
  )
    return true;
  return /^(?:[.#*[a-zA-Z][^{};=()]*?|:[\w-]+(?:\([^)]*\))?[^{};=]*?)\{\s*(?:\/\*[\s\S]*?\*\/\s*)*-{0,2}[a-zA-Z][\w-]*\s*:[^;{}]*[;}]/.test(
    body,
  );
};
