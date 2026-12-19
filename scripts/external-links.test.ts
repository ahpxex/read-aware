/**
 * Links that leave the app reach the system browser only through the opener
 * plugin. Inside Tauri the webview silently drops a `target="_blank"`
 * navigation, so a plain external anchor does nothing at all; every such
 * anchor in the app had died that way until they were routed through
 * `useExternalLink` (c9c9e9e2). Each anchor is wired by hand, so a new one
 * that forgets its click handler fails here instead of silently in the app.
 */
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dir, "..");

type Finding = { file: string; line: number };

/** `target="_blank"` anchors whose onClick is not a handler made by useExternalLink in the same file. */
function unroutedExternalLinks(file: string, source: string): Finding[] {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const handlers = new Set<string>();
  const anchors: { node: ts.JsxAttributes; at: number }[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === "useExternalLink"
    )
      handlers.add(node.name.text);
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      node.tagName.text === "a"
    )
      anchors.push({ node: node.attributes, at: node.getStart(sourceFile) });
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  const attribute = (attributes: ts.JsxAttributes, name: string) =>
    attributes.properties.find(
      (property): property is ts.JsxAttribute =>
        ts.isJsxAttribute(property) && ts.isIdentifier(property.name) && property.name.text === name,
    );
  const findings: Finding[] = [];
  for (const { node, at } of anchors) {
    const target = attribute(node, "target")?.initializer;
    if (!target || !ts.isStringLiteral(target) || target.text !== "_blank") continue;
    const onClick = attribute(node, "onClick")?.initializer;
    const handler =
      onClick && ts.isJsxExpression(onClick) && onClick.expression && ts.isIdentifier(onClick.expression)
        ? onClick.expression.text
        : null;
    if (handler && handlers.has(handler)) continue;
    findings.push({ file, line: sourceFile.getLineAndCharacterOfPosition(at).line + 1 });
  }
  return findings;
}

test("the check tells a routed external link from one the webview would drop", () => {
  const source = [
    'import { useExternalLink } from "../hooks/useExternalLink";',
    "export function Links() {",
    "  const openLink = useExternalLink();",
    "  const other = () => {};",
    "  return (",
    "    <>",
    '      <a href="https://example.com" target="_blank" onClick={openLink}>Routed</a>',
    '      <a href="https://example.com" target="_blank">Dropped</a>',
    '      <a href="https://example.com" target="_blank" onClick={other} />',
    '      <a href="#section">In-page</a>',
    "    </>",
    "  );",
    "}",
  ].join("\n");
  expect(unroutedExternalLinks("Links.tsx", source).map((finding) => finding.line)).toEqual([8, 9]);
});

test("every external link in the app opens through useExternalLink", () => {
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "apps/web/src"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx") && !file.endsWith(".stories.tsx"));
  expect(files.length).toBeGreaterThan(100);
  const findings = files.flatMap((file) => unroutedExternalLinks(file, readFileSync(join(ROOT, file), "utf8")));
  expect(findings).toEqual([]);
});

test("the opener capability lets the app open https links", () => {
  const capability = JSON.parse(
    readFileSync(join(ROOT, "apps/desktop/src-tauri/capabilities/default.json"), "utf8"),
  ) as { permissions: (string | { identifier: string; allow?: { url: string }[] })[] };
  const openUrl = capability.permissions.find(
    (permission) => typeof permission === "object" && permission.identifier === "opener:allow-open-url",
  );
  // The bare permission denies every URL; its scope is what lets links out.
  expect(typeof openUrl === "object" ? openUrl.allow?.map((scope) => scope.url) : undefined).toContain("https://**");
});
