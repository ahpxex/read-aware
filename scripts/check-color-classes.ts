/**
 * Rejects Tailwind's stock hues in product code. Color comes from the design
 * system's tokens (`text-danger`, `bg-scrim`, …) and from the reader's marks
 * (annotations/lib/mark-colors.ts); everything else is ink on paper. A stock
 * hue (`bg-emerald-50`, `text-red-400`) slips past that vocabulary one class at
 * a time, which is how the app came to have seven reds and a green that nothing
 * else in it shares.
 *
 * Every string and template literal in the app, the site, the design system and
 * the first-party plugins is checked, so class names built with `cn()` count
 * too. The neutral stone, white and black stay allowed: what lies over a book's
 * cover does not follow the theme.
 *
 *   bun scripts/check-color-classes.ts
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const SOURCE = /\.tsx?$/;
const CHECKED = [/^apps\/web\/src\//, /^apps\/landing\/src\//, /^packages\/ui\/src\//, /^plugins\/[^/]+\/src\//];

const HUE =
  /^[a-z-]+-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)(?:\/.+)?$/;

/** The classes in `text` that name a stock hue, without their variant prefixes (`hover:`, `dark:`). */
export function stockHues(text: string): string[] {
  return text
    .split(/\s+/)
    .map((token) => token.slice(token.lastIndexOf(":") + 1).replace(/^!/, ""))
    .filter((token) => HUE.test(token));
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
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const visit = (node: ts.Node) => {
      for (const className of stockHues(literalText(node) ?? "")) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        findings.push(`${file}:${line + 1}  ${className}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  if (findings.length > 0) {
    console.error(
      `${findings.length} stock color class(es). Use the design system's tokens (packages/ui/src/docs/Colors.mdx):`,
    );
    for (const finding of findings) console.error(`  ${finding}`);
    process.exit(1);
  }
  console.log("Colors come from the design system's tokens.");
}
