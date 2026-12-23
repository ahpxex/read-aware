// Engine syntax guard for the shipped bundle (issue #41): regex lookbehind
// `(?<=` / `(?<!` is a parse error on WebKit before Safari 16.4 (iOS
// 16.0–16.3, old desktop Safari 16), and one bad literal kills its whole
// module at evaluation time — before any try/catch around a later call could
// help. Every `.js` under dist is parsed: app chunks, the copied foliate
// runtime and vendored dependencies.
//
// String and template literals are checked too: a dependency can build a
// pattern from parts at module load (`new RegExp(parts.join("|"))`), and the
// part that carries the lookbehind is still a literal somewhere in the bundle.
// A lookbehind token in a string is regex source in practice.
//
// A literal inside a `try` block's body is exempt: feature-detection code
// (marked does this) can rely on the parse failure of a *new RegExp* inside
// the try — never a bare literal, which parses eagerly with its file. So is
// the true branch of `probe ? lookbehind : fallback` when `probe` is bound to
// such a detection (marked picks its link pattern that way): engines without
// lookbehind take the other branch. Bindings are resolved by the TypeScript
// checker, not by name, because minified bundles reuse short names per scope.
//
// CSS nesting guard (issue #59): Chrome before 112 — the frozen system WebView
// of Android e-readers and tablets without Google Play — drops every nested
// rule. Vite lowers the app's own stylesheets, but the foliate runtime reaches
// the webview verbatim, so every `.css` under dist is scanned, and so is every
// stylesheet written into a string or template literal of a dist script
// (`<style>` templates, `replaceSync` arguments); see css-nesting.ts.
//
// Older-engine fallbacks (issue #70): those same WebViews can be as old as 101,
// which knows neither `oklch()` nor the `translate`/`scale`/`rotate` properties.
// build/older-webviews.ts writes what they need; this checks it ran.
//
// Run via `bun run check:engine` after `vite build`.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { embeddedStylesheets, findNestedRules } from "./css-nesting";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(web, "dist");

const scripts: string[] = [];
const stylesheets: string[] = [];
const walk = (dir: string) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (entry.name.endsWith(".js")) scripts.push(path);
    else if (entry.name.endsWith(".css")) stylesheets.push(path);
  }
};
walk(dist);

/** Offset of a genuine lookbehind in `pattern`, or -1. An odd run of
 * backslashes before `(` means an escaped `\(` — literal text, not a group. */
const lookbehindAt = (pattern: string): number => {
  for (const token of ["(?<=", "(?<!"]) {
    let index = pattern.indexOf(token);
    while (index !== -1) {
      let backslashes = 0;
      for (let i = index - 1; i >= 0 && pattern[i] === "\\"; i -= 1) backslashes += 1;
      if (backslashes % 2 === 0) return index;
      index = pattern.indexOf(token, index + 1);
    }
  }
  return -1;
};

const findings: string[] = [];
const nesting: string[] = [];

const reportNesting = (where: string, css: string) => {
  for (const rule of findNestedRules(css))
    nesting.push(
      `${where}  \`${rule.selector.slice(0, 80)}\` nested in \`${rule.parent.slice(0, 80)}\` (line ${rule.line})`,
    );
};

const unsupported: string[] = [];
for (const file of stylesheets) {
  const css = readFileSync(file, "utf8");
  reportNesting(relative(web, file), css);
  if (/\bokl(?:ch|ab)\(/.test(css)) unsupported.push(`${relative(web, file)}  an oklch()/oklab() colour`);
  if (/[{;]\s*(?:translate|scale|rotate)\s*:/.test(css) && !/@supports not \(translate:\s*none\)/.test(css))
    unsupported.push(`${relative(web, file)}  translate/scale/rotate without a transform fallback`);
  if (/var\(--[\w-]+,\)/.test(css))
    unsupported.push(`${relative(web, file)}  an empty var() fallback without its space`);
}

/** The text of a string or template literal, `${…}` substituted by `0`. */
const literalText = (node: ts.Node): string | undefined => {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node))
    return node.head.text + node.templateSpans.map((span) => `0${span.literal.text}`).join("");
  return undefined;
};

const isLookbehindLiteral = (node: ts.Node, source: ts.SourceFile): boolean => {
  if (ts.isRegularExpressionLiteral(node)) {
    const literal = node.getText(source);
    return lookbehindAt(literal.slice(1, literal.lastIndexOf("/"))) >= 0;
  }
  return (
    (ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)) &&
    lookbehindAt(node.text) >= 0
  );
};

const contains = (node: ts.Node, test: (node: ts.Node) => boolean): boolean =>
  test(node) || (ts.forEachChild(node, (child) => contains(child, test) || undefined) ?? false);

const program = ts.createProgram(scripts, {
  allowJs: true,
  noLib: true,
  noResolve: true,
  noEmit: true,
  types: [],
  target: ts.ScriptTarget.ESNext,
});
const checker = program.getTypeChecker();

for (const file of scripts) {
  const source = program.getSourceFile(file);
  if (!source) throw new Error(`engine-compat: ${file} was not parsed`);
  const flag = (node: ts.Node) => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    const snippet = node.getText(source).replace(/\s+/g, " ").slice(0, 160);
    findings.push(`${relative(web, file)}:${line + 1}:${character + 1}  ${snippet}`);
  };

  // Variables initialised by a lookbehind support detection: a try block that
  // constructs a lookbehind pattern.
  const probes = new Set<ts.Symbol>();
  const findProbes = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      contains(
        node.initializer,
        (inner) => ts.isTryStatement(inner) && contains(inner.tryBlock, (lit) => isLookbehindLiteral(lit, source)),
      )
    ) {
      const symbol = checker.getSymbolAtLocation(node.name);
      if (symbol) probes.add(symbol);
    }
    ts.forEachChild(node, findProbes);
  };
  findProbes(source);
  const isProbe = (node: ts.Expression): boolean => {
    const symbol = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
    return symbol !== undefined && probes.has(symbol);
  };

  const scanStyles = (node: ts.Node): void => {
    const text = literalText(node);
    if (text !== undefined) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      for (const css of embeddedStylesheets(text)) reportNesting(`${relative(web, file)}:${line + 1}`, css);
    }
    // A template's `${…}` can hold literals of its own (a nested template, a
    // string). Its head and span texts are not literals to literalText, so
    // recursing reaches only those substitutions, never the same text twice.
    ts.forEachChild(node, scanStyles);
  };
  scanStyles(source);

  const visit = (node: ts.Node, exempt: boolean): void => {
    if (ts.isTryStatement(node)) {
      visit(node.tryBlock, true);
      if (node.catchClause) visit(node.catchClause, exempt);
      if (node.finallyBlock) visit(node.finallyBlock, exempt);
      return;
    }
    if (ts.isConditionalExpression(node)) {
      const condition = ts.isParenthesizedExpression(node.condition) ? node.condition.expression : node.condition;
      const negated =
        ts.isPrefixUnaryExpression(condition) && condition.operator === ts.SyntaxKind.ExclamationToken
          ? condition.operand
          : undefined;
      visit(node.condition, exempt);
      visit(node.whenTrue, exempt || isProbe(condition));
      visit(node.whenFalse, exempt || (negated !== undefined && isProbe(negated)));
      return;
    }
    if (!exempt && isLookbehindLiteral(node, source)) flag(node);
    ts.forEachChild(node, (child) => visit(child, exempt));
  };
  visit(source, false);
}

if (findings.length)
  console.error(
    `engine-compat: regex lookbehind shipped in the bundle — a parse error on Safari < 16.4 (issue #41):\n\n${findings.join("\n")}\n`,
  );
if (nesting.length)
  console.error(
    `engine-compat: CSS nesting shipped outside Vite's CSS pipeline — Chrome < 112 drops these rules (issue #59):\n\n${nesting.join("\n")}\n`,
  );
if (unsupported.length)
  console.error(
    `engine-compat: styles older Android WebViews drop, not lowered by build/older-webviews.ts (issue #70):\n\n${unsupported.join("\n")}\n`,
  );
if (findings.length || nesting.length || unsupported.length) process.exit(1);
console.log(
  `engine-compat: no regex lookbehind in ${scripts.length} dist scripts; no CSS nesting in ${stylesheets.length} dist stylesheets or their stylesheet literals; colours and transforms lowered`,
);
