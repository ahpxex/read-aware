/**
 * Keeps one stand-in for the native side in the web tests: the native shell
 * (`apps/web/tests/helpers/native-shell.ts`, through `installNativeShell()` or
 * `installAppDom()`). It sits below the app's IPC seam (`platform/ipc`), so a
 * failure the test names goes through the seam's normalisation into an
 * `IpcError` with its code, and a command the test did not answer fails it.
 *
 * Rejected in `apps/web/src` and `apps/web/tests`:
 *
 * - writing `__TAURI_INTERNALS__` by hand (an object property, an assignment,
 *   `Object.defineProperty`/`Reflect.defineProperty`); reading it, as
 *   `isTauri()` does with `"__TAURI_INTERNALS__" in window`, is fine;
 * - importing Tauri's IPC mock (`@tauri-apps/api/mocks`);
 * - replacing the seam itself: `spyOn(<platform/ipc namespace>, …)` or
 *   `mock.module(<platform/ipc>)`.
 *
 * Such a stand-in skips the normalisation, so a test can pass while the real
 * error path is broken, and it silently accepts commands it never meant to
 * answer (docs/development/testing.md). The few files that are themselves a
 * stand-in, or run outside bun's tests, are listed below with the reason.
 *
 *   bun scripts/check-native-stand-ins.ts
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";

const ROOT = resolve(import.meta.dir, "..");
const SOURCE = /\.(?:ts|tsx|js|jsx|mts|cts)$/;
const CHECKED = [/^apps\/web\/src\//, /^apps\/web\/tests\//];
const INTERNALS = "__TAURI_INTERNALS__";
const IPC_MODULE = join(ROOT, "apps/web/src/platform/ipc");

/** Files that may install a native stand-in of their own, and why. */
export const ALLOWED: Readonly<Record<string, string>> = {
  "apps/web/tests/helpers/native-shell.ts": "the native shell itself",
  "apps/web/tests/headless/shell.ts":
    "the headless app the agent evals run: a native side over an in-memory library, strict in its own way (an unprovided command fails by name)",
  "apps/web/tests/runtime/harness.ts":
    "the reader runtime suites in a real browser outside Tauri: an inert marker, no command is answered",
};

export type Finding = { file: string; line: number; what: string };

/** Whether an import specifier names `apps/web/src/platform/ipc`. */
function isIpcModule(file: string, specifier: string): boolean {
  if (specifier === "@/platform/ipc") return true;
  if (!specifier.startsWith(".")) return false;
  return resolve(ROOT, dirname(file), specifier).replace(/\.(?:ts|js)$/, "") === IPC_MODULE;
}

function propertyName(name: ts.PropertyName | ts.MemberName): string | undefined {
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return literal(name.expression);
  return undefined;
}

function literal(node: ts.Node): string | undefined {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined;
}

/** The property an assignment target writes: `x.__TAURI_INTERNALS__` or `x["__TAURI_INTERNALS__"]`. */
function writtenProperty(target: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(target)) return target.name.text;
  if (ts.isElementAccessExpression(target)) return literal(target.argumentExpression);
  return undefined;
}

/** `Object.defineProperty` / `Reflect.defineProperty`. */
function isDefineProperty(callee: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === "defineProperty" &&
    ts.isIdentifier(callee.expression) &&
    (callee.expression.text === "Object" || callee.expression.text === "Reflect")
  );
}

export function findNativeStandIns(file: string, text: string): Finding[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const findings: Finding[] = [];
  const report = (node: ts.Node, what: string) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    findings.push({ file, line: line + 1, what });
  };

  // Namespaces bound to the IPC seam (`import * as ipc from "@/platform/ipc"`).
  const ipcNamespaces = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    if (specifier === "@tauri-apps/api/mocks") report(statement, "imports Tauri's IPC mock");
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings) && isIpcModule(file, specifier))
      ipcNamespaces.add(bindings.name.text);
  }

  /** `import("…")` or `await import("…")` of the IPC seam. */
  const importsIpc = (node: ts.Expression): boolean => {
    const call = ts.isAwaitExpression(node) ? node.expression : node;
    if (!ts.isCallExpression(call) || call.expression.kind !== ts.SyntaxKind.ImportKeyword) return false;
    const specifier = call.arguments[0] && literal(call.arguments[0]);
    return specifier !== undefined && isIpcModule(file, specifier);
  };
  // …and the ones loaded at run time (`const ipc = await import("./ipc")`).
  const bindNamespaces = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      importsIpc(node.initializer)
    )
      ipcNamespaces.add(node.name.text);
    ts.forEachChild(node, bindNamespaces);
  };
  bindNamespaces(source);

  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node) || ts.isMethodDeclaration(node)) {
      if (propertyName(node.name) === INTERNALS) report(node, `defines ${INTERNALS}`);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      writtenProperty(node.left) === INTERNALS
    ) {
      report(node, `assigns ${INTERNALS}`);
    } else if (ts.isCallExpression(node)) {
      const [first, second] = node.arguments;
      if (isDefineProperty(node.expression) && second && literal(second) === INTERNALS)
        report(node, `defines ${INTERNALS}`);
      const callee = node.expression;
      if (ts.isIdentifier(callee) && callee.text === "spyOn" && first && ts.isIdentifier(first))
        if (ipcNamespaces.has(first.text)) report(node, "spies on platform/ipc");
      if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "module" &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === "mock" &&
        first &&
        literal(first) !== undefined &&
        isIpcModule(file, literal(first)!)
      )
        report(node, "replaces platform/ipc with mock.module");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

function checkedSources(): string[] {
  const output = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return output
    .split("\0")
    .filter((file) => SOURCE.test(file) && CHECKED.some((pattern) => pattern.test(file)) && !(file in ALLOWED))
    .filter((file) => existsSync(join(ROOT, file)));
}

if (import.meta.main) {
  const findings: Finding[] = [];
  for (const file of checkedSources()) {
    const text = readFileSync(join(ROOT, file), "utf8");
    if (!text.includes(INTERNALS) && !text.includes("@tauri-apps/api/mocks") && !text.includes("ipc")) continue;
    findings.push(...findNativeStandIns(file, text));
  }
  if (findings.length > 0) {
    console.error(
      `${findings.length} hand-made native stand-in(s). Tests answer the native side through the native shell (installNativeShell() or installAppDom(), docs/development/testing.md), below platform/ipc, so failures go through the real normalisation:`,
    );
    for (const finding of findings) console.error(`  ${finding.file}:${finding.line}  ${finding.what}`);
    process.exit(1);
  }
  console.log("Web tests stand in for the native side only through the native shell.");
}
