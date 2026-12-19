/**
 * Rejects a caught failure's own text on a user-facing surface: `error.message`,
 * `String(error)` or `${error}` of a caught value, passed to a toast's
 * `description` or `title`, put into a React state setter, or rendered in JSX.
 * That text is developer-facing English (often a path or a provider's reply);
 * users get localized copy through `describeError` or the surface's own line,
 * and the raw failure goes to the log (see CLAUDE.md, "Errors and IPC").
 *
 * A caught value is a `catch (error)` binding or the parameter of a `.catch()`
 * or `.then(_, onRejected)` handler. A surface that must show the raw text (a
 * diagnostics view) says why in a comment containing `raw error text:` on or
 * directly above the statement.
 *
 *   bun scripts/check-raw-error-text.ts
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const SOURCE = /\.tsx?$/;
const CHECKED = [/^apps\/web\/src\//, /^packages\/ui\/src\//, /^plugins\/[^/]+\/src\//];
const SKIPPED = /\.(test|stories)\.tsx?$/;
const DOCUMENTED = /raw error text:/i;

type Finding = { file: string; line: number; text: string };

function checkedSources(): string[] {
  const output = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  });
  return output
    .split("\0")
    .filter((file) => SOURCE.test(file) && !SKIPPED.test(file) && CHECKED.some((pattern) => pattern.test(file)));
}

/** The name and scope of a binding that holds a caught failure. */
type Caught = { name: string; scope: ts.Node };

function caughtBindings(node: ts.Node): Caught[] {
  if (ts.isCatchClause(node)) {
    const name = node.variableDeclaration?.name;
    return name && ts.isIdentifier(name) ? [{ name: name.text, scope: node.block }] : [];
  }
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return [];
  const method = node.expression.name.text;
  const handler = method === "catch" ? node.arguments[0] : method === "then" ? node.arguments[1] : undefined;
  if (!handler || !(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))) return [];
  const parameter = handler.parameters[0]?.name;
  return parameter && ts.isIdentifier(parameter) ? [{ name: parameter.text, scope: handler.body }] : [];
}

const isNamed = (node: ts.Node, name: string) => ts.isIdentifier(node) && node.text === name;

/** `error.message`, `String(error)` or a template carrying `error` / `error.message`. */
function isRawText(node: ts.Node, name: string): boolean {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === "message" && isNamed(node.expression, name);
  if (ts.isCallExpression(node))
    return isNamed(node.expression, "String") && node.arguments.length === 1 && isNamed(node.arguments[0]!, name);
  if (ts.isTemplateExpression(node))
    return node.templateSpans.some((span) => isNamed(span.expression, name) || isRawText(span.expression, name));
  return false;
}

const calleeName = (call: ts.CallExpression): string | undefined => {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) {
    const target = callee.expression;
    // `toast.error(...)` names its surface by the object.
    return ts.isIdentifier(target) && /toast$/i.test(target.text) ? target.text : callee.name.text;
  }
  return undefined;
};

/** The user-facing surface `node` flows into, if any, up to `scope`. */
function surface(node: ts.Node, scope: ts.Node): string | undefined {
  let child: ts.Node = node;
  for (let parent = node.parent; parent && child !== scope; child = parent, parent = parent.parent) {
    if (ts.isJsxExpression(parent) || ts.isJsxAttribute(parent)) return "rendered in JSX";
    if (ts.isPropertyAssignment(parent) && child === parent.initializer) {
      const key = parent.name.getText();
      const call = parent.parent.parent;
      if (
        (key === "description" || key === "title") &&
        ts.isCallExpression(call) &&
        /toast$/i.test(calleeName(call) ?? "")
      )
        return `a toast's ${key}`;
    }
    if (ts.isCallExpression(parent) && parent.arguments.includes(child as ts.Expression)) {
      const name = calleeName(parent) ?? "";
      if (/^set[A-Z]\w*$/.test(name)) return `state set by ${name}`;
      if (/toast$/i.test(name)) return "a toast";
      return undefined;
    }
    // A value that leaves through a function boundary is no longer this text.
    if (ts.isFunctionLike(parent)) return undefined;
  }
  return undefined;
}

function enclosingStatement(node: ts.Node): ts.Node {
  let current = node;
  while (current.parent && !ts.isBlock(current.parent) && !ts.isSourceFile(current.parent)) current = current.parent;
  return current;
}

function documented(text: string, source: ts.SourceFile, node: ts.Node): boolean {
  const statement = enclosingStatement(node);
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  const lineText = text.split("\n")[line] ?? "";
  return DOCUMENTED.test(text.slice(statement.getFullStart(), statement.getStart(source))) || DOCUMENTED.test(lineText);
}

export function findRawErrorText(file: string, text: string): Finding[] {
  const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const findings: Finding[] = [];
  const inspect = ({ name, scope }: Caught) => {
    const visit = (node: ts.Node) => {
      if (isRawText(node, name)) {
        const where = surface(node, scope);
        if (where && !documented(text, source, node)) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          findings.push({ file, line: line + 1, text: `${node.getText(source)} → ${where}` });
        }
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(scope);
  };
  const walk = (node: ts.Node) => {
    for (const caught of caughtBindings(node)) inspect(caught);
    ts.forEachChild(node, walk);
  };
  walk(source);
  return findings;
}

if (import.meta.main) {
  const findings = checkedSources().flatMap((file) => findRawErrorText(file, readFileSync(file, "utf8")));
  for (const finding of findings) console.error(`${finding.file}:${finding.line}: ${finding.text}`);
  if (findings.length) {
    console.error(
      `\n${findings.length} caught failure(s) shown as raw text. Show describeError(error).body or the surface's localized line, and log the error.`,
    );
    process.exit(1);
  }
  console.log("No caught failure reaches a user-facing surface as raw text.");
}
