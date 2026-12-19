/**
 * Rejects a `transition-[…]` list that names `transform` on an element moved by
 * Tailwind's `translate-*`, `scale-*` or `rotate-*` utilities.
 *
 * Tailwind v4 writes those utilities to the individual `translate`, `scale` and
 * `rotate` properties, not to `transform`. A hand-written list such as
 * `transition-[transform,opacity]` therefore animates only the opacity: the
 * element jumps into place. That is how the reader's side panels stopped
 * sliding and the dialogs stopped rising, and with the slide gone, nothing
 * showed that the overlay no longer had to survive a focus mid-slide. Name the
 * properties the utilities write (`transition-[translate,opacity]`) or use
 * `transition-transform`, which covers all four.
 *
 * The class names an element gets are read together: every string and template
 * literal inside one `className` attribute, or one `cn()`/`clsx()` call outside
 * JSX. A `transform` list next to an inline `style={{ transform }}` is fine and
 * is not reported.
 *
 *   bun scripts/check-transition-properties.ts
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const SOURCE = /\.tsx?$/;
const CHECKED = [/^apps\/web\/src\//, /^packages\/ui\/src\//, /^plugins\/[^/]+\/src\//, /^apps\/landing\/src\//];
const CLASS_CALLS = new Set(["cn", "clsx", "cva"]);

/** A utility with its variant prefixes (`hover:`, `md:`) and `!`/`-` stripped. */
function utility(token: string): string {
  return token
    .slice(token.lastIndexOf(":") + 1)
    .replace(/^!/, "")
    .replace(/^-/, "");
}

const MOVES = /^(?:translate|scale|rotate)(?:-[xyz])?-/;
const ARBITRARY_TRANSITION = /^transition-\[([^\]]+)\]$/;

export type Finding = { file: string; line: number; transition: string; moves: string };

function literalText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) return node.text;
  return undefined;
}

function isClassGroup(node: ts.Node): boolean {
  if (ts.isJsxAttribute(node)) return node.name.getText() === "className";
  if (ts.isCallExpression(node)) return ts.isIdentifier(node.expression) && CLASS_CALLS.has(node.expression.text);
  return false;
}

export function findTransformTransitions(file: string, text: string): Finding[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const findings: Finding[] = [];

  const checkGroup = (group: ts.Node) => {
    let transition: { name: string; node: ts.Node } | undefined;
    let moves: string | undefined;
    const collect = (node: ts.Node) => {
      const value = literalText(node);
      if (value !== undefined) {
        for (const token of value.split(/\s+/)) {
          const name = utility(token);
          const list = ARBITRARY_TRANSITION.exec(name)?.[1]?.split(",");
          if (list?.includes("transform") && !transition) transition = { name, node };
          if (MOVES.test(name)) moves ??= name;
        }
      }
      ts.forEachChild(node, collect);
    };
    collect(group);
    if (transition && moves) {
      const { line } = source.getLineAndCharacterOfPosition(transition.node.getStart(source));
      findings.push({ file, line: line + 1, transition: transition.name, moves });
    }
  };

  const visit = (node: ts.Node) => {
    if (isClassGroup(node)) {
      checkGroup(node);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

function checkedSources(): string[] {
  const output = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  });
  return output.split("\0").filter((file) => SOURCE.test(file) && CHECKED.some((pattern) => pattern.test(file)));
}

if (import.meta.main) {
  const findings: Finding[] = [];
  for (const file of checkedSources()) {
    const text = readFileSync(file, "utf8");
    if (!text.includes("transition-[")) continue;
    findings.push(...findTransformTransitions(file, text));
  }
  if (findings.length > 0) {
    console.error(
      `${findings.length} transition list(s) name \`transform\` for an element moved by translate/scale/rotate utilities, which Tailwind v4 writes to their own properties. Name those (transition-[translate,…]) or use transition-transform:`,
    );
    for (const finding of findings) {
      console.error(`  ${finding.file}:${finding.line}  ${finding.transition} with ${finding.moves}`);
    }
    process.exit(1);
  }
  console.log("Transitions name the properties their elements move.");
}
