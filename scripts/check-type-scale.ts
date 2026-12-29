/**
 * Rejects font sizes outside the design system's scale. Text comes in 11, 12,
 * 13, 14 and 16px (`text-eyebrow`, `text-caption`, `text-label`, `text-sm`,
 * `text-base`), titles in 18 and 24 (`text-lg`, `text-2xl`), and 30 (`text-3xl`)
 * for a screen that holds one thing. A size of its own (`text-[13px]`), and the
 * steps of Tailwind's scale the app leaves out (`text-xs`, `text-xl`), slip in
 * one class at a time, which is how the app came to have thirteen sizes, some a
 * pixel apart.
 *
 * Every string and template literal in the app, the design system and the
 * first-party plugins is checked, so class names built with `cn()` count too.
 * What the reader sets (a book's pages, the type of a chat) is a style, not a
 * class, and is not held to the scale; the marketing site has its own.
 *
 *   bun scripts/check-type-scale.ts
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const SOURCE = /\.tsx?$/;
const CHECKED = [/^apps\/web\/src\//, /^packages\/ui\/src\//, /^plugins\/[^/]+\/src\//];

const OFF_SCALE = /^text-(?:xs|xl|[4-9]xl|\[\d*\.?\d+(?:px|rem|em|pt)\])(?:\/.+)?$/;

/** Sizes that are drawings rather than text, by file. Say why beside each. */
const EXCEPTIONS: Record<string, string[]> = {
  "apps/web/src/features/settings/components/AppearanceControls.tsx": ["text-[52px]"],
  // The first letter standing in for a cover too small for words; it takes its size from the cover.
  "apps/web/src/features/library/components/BookFace.tsx": ["text-[0.55em]"],
};

/** The classes in `text` that name a size outside the scale, without their variant prefixes (`sm:`). */
export function offScaleSizes(text: string): string[] {
  return text
    .split(/\s+/)
    .map((token) => token.slice(token.lastIndexOf(":") + 1).replace(/^!/, ""))
    .filter((token) => OFF_SCALE.test(token));
}

function checkedSources(): string[] {
  const output = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  });
  return output.split("\0").filter((file) => SOURCE.test(file) && CHECKED.some((pattern) => pattern.test(file)));
}

function literalText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) return node.text;
  return undefined;
}

if (import.meta.main) {
  const findings: string[] = [];
  for (const file of checkedSources()) {
    const text = readFileSync(file, "utf8");
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node) => {
      for (const className of offScaleSizes(literalText(node) ?? "")) {
        if (EXCEPTIONS[file]?.includes(className)) continue;
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        findings.push(`${file}:${line + 1}  ${className}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  if (findings.length > 0) {
    console.error(`${findings.length} font size(s) outside the type scale (packages/ui/src/docs/Typography.mdx):`);
    for (const finding of findings) console.error(`  ${finding}`);
    process.exit(1);
  }
  console.log("Font sizes come from the type scale.");
}
