/**
 * Rejects typewriter punctuation in the words people read: `"x"` and `it's`
 * where a page has “x” and it’s, three full stops where it has an ellipsis, and
 * in Simplified Chinese the Western “” where the app writes 「」. Text typed into
 * a catalog comes out of a keyboard with the straight forms, so without a check
 * the two kinds mix, sometimes in one sentence.
 *
 * Checked: the app's catalogs, the manifests and string tables of the
 * first-party plugins, and the site: its resources, whose Markdown may hold
 * code, and the English pages written in place. The full-width marks of Chinese
 * have their own tests (zh-punctuation.test.ts in the app and in the site).
 *
 *   bun scripts/check-copy-punctuation.ts
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const CATALOG = /^apps\/web\/src\/i18n\/locales\/([^/]+)\/[^/]+\.json$/;
const SITE_RESOURCE = /^apps\/landing\/src\/i18n\/resources\/([^/.]+)\.[^/]+\.json$/;
const SITE_PAGE = /^apps\/landing\/src\/(?:routes|components)\/.+\.tsx$/;
const PLUGIN_COPY = /^plugins\/[^/]+\/(?:manifest\.json|src\/[a-z-]*strings\.ts)$/;

/** What is wrong with `text`, in words; nothing when it is set as it should be. */
export function typewriterMarks(text: string, simplifiedChinese: boolean): string[] {
  const marks: string[] = [];
  if (/"/.test(text)) marks.push("straight double quote");
  if (/[\p{L}\d]'|'\p{L}/u.test(text)) marks.push("straight apostrophe");
  if (/\.\.\./.test(text)) marks.push("three full stops");
  if (simplifiedChinese && /[“”‘’]/.test(text)) marks.push("Western quotes in Chinese (use 「」)");
  return marks;
}

/** What of a Markdown text is read as words: not its code, link targets, tags and addresses, nor the value `"*"`. */
export function prose(markdown: string): string {
  if (/^\s*\{\n/.test(markdown)) return ""; // a sample file
  return markdown.replace(/```[\s\S]*?```|`[^`\n]*`|\]\([^)]*\)|<[^>\n]+>|https?:\/\/\S+|"\*"/g, " ");
}

/** Simplified Chinese by its characters: a plugin's table holds every language in one file. */
const isSimplified = (text: string) => /[这们为个还没让页读开关设该应时间样从对]/.test(text);

function literals(file: string): string[] {
  // A JSON file is an expression in TypeScript's grammar once it stands in parentheses.
  const json = file.endsWith(".json");
  const text = readFileSync(file, "utf8");
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, json ? `(${text})` : text, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && /^(?:code|pre)$/.test(node.openingElement.tagName.getText(source))) return;
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) found.push(node.text);
    else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

if (import.meta.main) {
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  }).split("\0");
  const findings: string[] = [];
  for (const file of files) {
    const locale = CATALOG.exec(file)?.[1];
    const site = SITE_RESOURCE.exec(file)?.[1] ?? (SITE_PAGE.test(file) ? "en" : undefined);
    if (locale === undefined && site === undefined && !PLUGIN_COPY.test(file)) continue;
    for (const literal of literals(file)) {
      const text = site === undefined ? literal : prose(literal);
      const simplified =
        locale !== undefined ? locale === "zh-Hans" : site !== undefined ? site === "zh" : isSimplified(text);
      for (const mark of typewriterMarks(text, simplified)) findings.push(`${file}  ${mark}: ${text.slice(0, 80)}`);
    }
  }
  if (findings.length > 0) {
    console.error(`${findings.length} string(s) with typewriter punctuation:`);
    for (const finding of findings) console.error(`  ${finding}`);
    process.exit(1);
  }
  console.log("Copy uses typographic punctuation.");
}
