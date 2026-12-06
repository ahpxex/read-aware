/**
 * Rejects half-width punctuation in Chinese copy. Chinese prose takes the
 * full-width forms (，；：？！（）), and the shipped locales use them almost
 * everywhere; the half-width ones crept in one feature at a time, copied from
 * Simplified into Traditional along with the rest of the string. Machine
 * translation is told the convention (packages/agent/src/translate-run.ts,
 * scripts/translate-changelog.ts); this check holds the hand-written copy to it.
 *
 * Every user-facing string is checked: JSON resource values, and string
 * literals, template text and JSX text in the app, the design system, the
 * landing site, the relay and the first-party plugins (strings handed to
 * `RegExp` are patterns, not copy). Every string in a Chinese resource file
 * (`locales/zh-*`, `resources/zh*.json`) is Chinese. Elsewhere a string counts
 * as Chinese when it has no kana or Hangul — Japanese strings carry kana and
 * keep their own conventions — and Han characters make up a fair share of its
 * words, placeholders and markup aside, so an English sentence that names
 * 坚果云 keeps its commas. In Chinese, `,` `;` `:` `?` `!` are wrong when
 * a Han character or full-width punctuation sits beside them (a space between
 * allowed), and a pair of parentheses is wrong when it encloses Chinese; a
 * thousands separator, a Markdown link target, `HTTP(S)` or an English phrase
 * inside the Chinese stays as it is.
 *
 *   bun scripts/check-chinese-punctuation.ts
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const CHECKED = [
  /^apps\/web\/src\//,
  /^apps\/landing\/src\//,
  /^apps\/relay\/src\//,
  /^packages\/ui\/src\//,
  /^plugins\/[^/]+\/src\//,
  /^plugins\/[^/]+\/manifest\.json$/,
];
/** Test data quotes book text and file names verbatim; it is not copy. */
const EXCLUDED = /(?:\.test\.tsx?$|\/tests?\/|\/fixtures?\/)/;
const SOURCE = /\.(?:tsx?|json)$/;

const HAN = /\p{Script=Han}/u;
const NOT_CHINESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** Han, or CJK / full-width punctuation such as 。、「」—— (the em dash pair is common in this copy). */
const WIDE = String.raw`[\p{Script=Han}\u3000-\u303f\uff00-\uffef\u2014\u2026]`;
const HALF = String.raw`[,;:?!]`;
const MISPLACED = new RegExp(String.raw`(?<=${WIDE} ?)${HALF}|${HALF}(?= ?${WIDE})`, "gu");
/** A parenthesis pair around anything Chinese. */
const CHINESE_PARENS = /\(([^()]*\p{Script=Han}[^()]*)\)/gu;
const LATIN = /\p{Script=Latin}/gu;
const HAN_ALL = /\p{Script=Han}/gu;
/** `{{count}}`, `{name}`, `<author>`: names in the markup, not words of the sentence. */
const PLACEHOLDERS = /\{\{[^}]*\}\}|\{[^}]*\}|<[^>]*>/g;
/** Resource files whose every string is Chinese. */
const CHINESE_RESOURCE = /(?:\/locales\/zh-[^/]+\/[^/]+|\/resources\/zh[.-][^/]*)\.json$/;

const FULL_WIDTH: Record<string, string> = { ",": "，", ";": "；", ":": "：", "?": "？", "!": "！" };

type Finding = { file: string; line: number; excerpt: string };

function checkedSources(): string[] {
  const output = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  });
  return output
    .split("\0")
    .filter((file) => SOURCE.test(file) && CHECKED.some((pattern) => pattern.test(file)) && !EXCLUDED.test(file));
}

/**
 * Chinese prose rather than another language quoting a Chinese name. A Han
 * character carries about a word, so a third as many Han as Latin letters is
 * already a Chinese sentence with English terms in it.
 */
function isChinese(text: string): boolean {
  if (NOT_CHINESE.test(text)) return false;
  const words = text.replace(PLACEHOLDERS, " ");
  const han = words.match(HAN_ALL)?.length ?? 0;
  const latin = words.match(LATIN)?.length ?? 0;
  return han > 0 && han * 3 >= latin;
}

/**
 * Each misplaced mark in `text`, shown in its context with the fix. `chinese`
 * says the text is known to be Chinese (it comes from a Chinese resource);
 * otherwise its script mix decides.
 */
export function misplacedPunctuation(text: string, chinese = isChinese(text)): string[] {
  if (!chinese || !HAN.test(text)) return [];
  const excerpt = (at: number, length: number, fix: string) =>
    `${text.slice(Math.max(0, at - 12), at)}[${text.slice(at, at + length)} → ${fix}]${text.slice(at + length, at + length + 12)}`.replace(
      /\s+/g,
      " ",
    );
  const marks = [...text.matchAll(MISPLACED)].map((match) => ({
    at: match.index,
    text: excerpt(match.index, 1, FULL_WIDTH[match[0]] ?? match[0]),
  }));
  const parens = [...text.matchAll(CHINESE_PARENS)].map((match) => ({
    at: match.index,
    text: excerpt(match.index, match[0].length, `（${match[1]}）`),
  }));
  return [...marks, ...parens].sort((a, b) => a.at - b.at).map((mark) => mark.text);
}

/** `RegExp("…")` and `new RegExp("…")`: a pattern, whatever its characters. */
function isPatternArgument(node: ts.Node): boolean {
  // Climb out of the pieces a pattern is assembled from: template parts, a
  // `String.raw` tag, string concatenation, parentheses.
  let piece = node;
  while (
    piece.parent &&
    (ts.isTemplateExpression(piece.parent) ||
      ts.isTemplateSpan(piece.parent) ||
      ts.isTaggedTemplateExpression(piece.parent) ||
      ts.isParenthesizedExpression(piece.parent) ||
      (ts.isBinaryExpression(piece.parent) && piece.parent.operatorToken.kind === ts.SyntaxKind.PlusToken))
  ) {
    piece = piece.parent;
  }
  const call = piece.parent;
  if (!call || !(ts.isCallExpression(call) || ts.isNewExpression(call))) return false;
  return ts.isIdentifier(call.expression) && call.expression.text === "RegExp" && call.expression !== piece;
}

function literalText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) return node.text;
  if (ts.isJsxText(node)) return node.text;
  return undefined;
}

function checkScript(file: string, text: string, findings: Finding[]) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = (node: ts.Node) => {
    const value = literalText(node);
    if (value !== undefined && !isPatternArgument(node)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      for (const excerpt of misplacedPunctuation(value)) findings.push({ file, line: line + 1, excerpt });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

function checkJson(file: string, text: string, findings: Finding[]) {
  const lines = text.split("\n");
  // Report against the line that holds the value, so the finding is clickable.
  const lineOf = (value: string) => {
    const quoted = JSON.stringify(value).slice(1, -1);
    const index = lines.findIndex((line) => line.includes(quoted));
    return index === -1 ? 1 : index + 1;
  };
  const chineseFile = CHINESE_RESOURCE.test(file);
  const visit = (value: unknown) => {
    if (typeof value === "string") {
      const excerpts = misplacedPunctuation(value, chineseFile || isChinese(value));
      for (const excerpt of excerpts) findings.push({ file, line: lineOf(value), excerpt });
    } else if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (value !== null && typeof value === "object") {
      Object.values(value).forEach(visit);
    }
  };
  visit(JSON.parse(text));
}

if (import.meta.main) {
  const findings: Finding[] = [];
  for (const file of checkedSources()) {
    const text = readFileSync(file, "utf8");
    if (!HAN.test(text)) continue;
    if (file.endsWith(".json")) checkJson(file, text, findings);
    else checkScript(file, text, findings);
  }

  if (findings.length > 0) {
    console.error(`${findings.length} half-width punctuation mark(s) in Chinese copy. Use the full-width forms:`);
    for (const finding of findings) console.error(`  ${finding.file}:${finding.line}  ${finding.excerpt}`);
    process.exit(1);
  }
  console.log("Chinese copy uses full-width punctuation.");
}
