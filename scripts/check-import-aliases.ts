/**
 * Keeps imports inside an app on its path aliases instead of `../../../` chains.
 *
 * Each app declares its aliases once, as `compilerOptions.paths` in its
 * tsconfig.json (`@/*` → `src/*`, plus any others it names); its Vite config
 * maps the same prefixes for the bundler. A relative specifier is reported when
 * it lands in an aliased directory and either climbs two or more levels
 * (`../../`) or crosses from one aliased directory, or from outside all of them,
 * into another (a test reaching into `src/`). Short hops inside one directory
 * tree (`./x`, `../x`) stay relative, and so do paths to anything no alias
 * covers, such as another workspace's shared fixtures.
 *
 * Aliases exist only inside their app: another workspace that imports an app
 * module compiles and runs it under its own tsconfig, which does not know them.
 * So a module imported from outside the app, and every app module it reaches,
 * is held to the opposite rule: its imports must be relative.
 *
 * Static and dynamic imports, re-exports, `import("…")` types and the first
 * argument of `mock.module(…)` are checked.
 *
 *   bun scripts/check-import-aliases.ts         # report
 *   bun scripts/check-import-aliases.ts --fix   # rewrite them
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import ts from "typescript";

/**
 * Each app and the directories under it whose sources are checked. Not
 * apps/web/.storybook: `sb.mock()` in its preview must name local modules by
 * relative path, never by alias. Not the foliate engine either: it compiles on
 * its own tsconfig, which declares no aliases.
 */
const APPS: { dir: string; checked: string[] }[] = [
  { dir: "apps/web", checked: ["src", "tests", "scripts"] },
  { dir: "apps/landing", checked: ["src", "tests", "scripts"] },
];
const SOURCE = /\.(ts|tsx|mts)$/;
const GENERATED = /\.gen\.ts$/;
const MODULE_EXTENSIONS = [".ts", ".tsx", ".mts", "/index.ts", "/index.tsx"];

type Alias = { prefix: string; dir: string };
type Specifier = { literal: ts.StringLiteralLike; target: string };
type Finding = { file: string; line: number; specifier: string; replacement: string };

const repo = resolve(dirname(new URL(import.meta.url).pathname), "..");
const fix = process.argv.includes("--fix");

/** The `@x/*` → `./dir/*` entries of an app's tsconfig, longest directory first. */
function aliasesOf(app: string): Alias[] {
  const path = join(repo, app, "tsconfig.json");
  const { config, error } = ts.readConfigFile(path, ts.sys.readFile);
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
  const paths: Record<string, string[]> = config.compilerOptions?.paths ?? {};
  const aliases = Object.entries(paths).map(([key, [target]]) => {
    if (!key.endsWith("/*") || !target?.endsWith("/*")) throw new Error(`${path}: unsupported paths entry ${key}`);
    return { prefix: key.slice(0, -1), dir: resolve(dirname(path), target.slice(0, -2)) };
  });
  if (aliases.length === 0) throw new Error(`${path} declares no path aliases`);
  return aliases.sort((a, b) => b.dir.length - a.dir.length);
}

function within(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir + sep);
}

function trackedSources(paths: string[]): string[] {
  const output = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", ...paths], {
    cwd: repo,
    encoding: "utf8",
  });
  return output.split("\0").filter((file) => SOURCE.test(file) && !GENERATED.test(file));
}

const sources = new Map<string, ts.SourceFile>();
function sourceOf(file: string): ts.SourceFile {
  let source = sources.get(file);
  if (!source) {
    const text = readFileSync(file, "utf8");
    source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    sources.set(file, source);
  }
  return source;
}

/** Module specifier literals: imports, re-exports, import types, `import()` and `mock.module()`. */
function literals(source: ts.SourceFile): ts.StringLiteralLike[] {
  const found: ts.StringLiteralLike[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      if (ts.isStringLiteralLike(node.moduleSpecifier)) found.push(node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      if (ts.isLiteralTypeNode(argument) && ts.isStringLiteralLike(argument.literal)) found.push(argument.literal);
    } else if (ts.isCallExpression(node)) {
      const [first] = node.arguments;
      const callee = node.expression;
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isMockModule =
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "module" &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === "mock";
      if ((isImport || isMockModule) && first && ts.isStringLiteralLike(first)) found.push(first);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The path a relative or aliased specifier names (before extension lookup), or undefined for packages. */
function targetOf(file: string, specifier: string, aliases: Alias[]): string | undefined {
  const cut = specifier.search(/[?#]/);
  const path = cut < 0 ? specifier : specifier.slice(0, cut);
  if (path.startsWith("./") || path.startsWith("../")) return resolve(dirname(file), path);
  const alias = aliases.find((candidate) => path.startsWith(candidate.prefix));
  return alias ? join(alias.dir, path.slice(alias.prefix.length)) : undefined;
}

function specifiers(file: string, aliases: Alias[]): Specifier[] {
  return literals(sourceOf(file)).flatMap((literal) => {
    const target = targetOf(file, literal.text, aliases);
    return target === undefined ? [] : [{ literal, target }];
  });
}

/** The source file a target path loads, following bundler-style extension and index lookup. */
function moduleFile(target: string): string | undefined {
  const candidates = [target, ...MODULE_EXTENSIONS.map((extension) => target + extension)];
  if (target.endsWith(".js")) candidates.push(`${target.slice(0, -".js".length)}.ts`);
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
}

/** App modules another workspace imports, and every app module they reach. */
function sharedModules(app: string, aliases: Alias[]): Set<string> {
  const appDir = join(repo, app);
  const outside = trackedSources(["."]).filter(
    (file) => !within(join(repo, file), appDir) && !file.includes("node_modules/"),
  );
  const pending: string[] = [];
  for (const file of outside) {
    const absolute = join(repo, file);
    if (!readFileSync(absolute, "utf8").includes(app.split("/").at(-1)!)) continue;
    for (const { literal } of specifiers(absolute, [])) {
      const target = resolve(dirname(absolute), literal.text.replace(/[?#].*$/, ""));
      const module = within(target, appDir) ? moduleFile(target) : undefined;
      if (module) pending.push(module);
    }
  }
  const shared = new Set<string>();
  for (let module = pending.pop(); module !== undefined; module = pending.pop()) {
    if (shared.has(module) || !SOURCE.test(module)) continue;
    shared.add(module);
    for (const { target } of specifiers(module, aliases)) {
      const next = within(target, appDir) ? moduleFile(target) : undefined;
      if (next) pending.push(next);
    }
  }
  return shared;
}

/** The specifier `literal` should be written as in `file`, or undefined when it is already right. */
function expected(file: string, { literal, target }: Specifier, aliases: Alias[], shared: boolean): string | undefined {
  const specifier = literal.text;
  const cut = specifier.search(/[?#]/);
  const suffix = cut < 0 ? "" : specifier.slice(cut);
  const isRelative = specifier.startsWith("./") || specifier.startsWith("../");
  if (shared) {
    if (isRelative) return undefined;
    const path = relative(dirname(file), target).split(sep).join(posix.sep);
    return `${path.startsWith("../") ? path : `./${path}`}${suffix}`;
  }
  if (!isRelative) return undefined;
  const to = aliases.find((alias) => within(target, alias.dir));
  if (!to || target === to.dir) return undefined;
  const from = aliases.find((alias) => within(file, alias.dir));
  if (from === to && !specifier.startsWith("../../")) return undefined;
  return `${to.prefix}${relative(to.dir, target).split(sep).join(posix.sep)}${suffix}`;
}

const findings: Finding[] = [];
const sharedFindings: Finding[] = [];
for (const app of APPS) {
  const aliases = aliasesOf(app.dir);
  const shared = sharedModules(app.dir, aliases);
  for (const file of trackedSources(app.checked.map((dir) => `${app.dir}/${dir}`))) {
    const absolute = join(repo, file);
    const isShared = shared.has(absolute);
    const source = sourceOf(absolute);
    const edits: { start: number; end: number; text: string }[] = [];
    for (const specifier of specifiers(absolute, aliases)) {
      const replacement = expected(absolute, specifier, aliases, isShared);
      if (replacement === undefined) continue;
      const start = specifier.literal.getStart(source);
      const { line } = source.getLineAndCharacterOfPosition(start);
      (isShared ? sharedFindings : findings).push({
        file,
        line: line + 1,
        specifier: specifier.literal.text,
        replacement,
      });
      // Replace the text between the quotes, keeping the quote style.
      edits.push({ start: start + 1, end: specifier.literal.getEnd() - 1, text: replacement });
    }
    if (fix && edits.length > 0) {
      let next = source.text;
      for (const edit of edits.sort((a, b) => b.start - a.start)) {
        next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
      }
      writeFileSync(absolute, next);
    }
  }
}

const total = findings.length + sharedFindings.length;
if (fix) {
  console.log(`Rewrote ${total} import(s).`);
} else if (total > 0) {
  if (findings.length > 0) {
    console.error(`${findings.length} relative import(s) should use the app's path alias (tsconfig.json paths):`);
    for (const f of findings) console.error(`  ${f.file}:${f.line}  "${f.specifier}" → "${f.replacement}"`);
  }
  if (sharedFindings.length > 0) {
    console.error(
      `${sharedFindings.length} import(s) in modules other workspaces import must stay relative (the alias exists only inside the app):`,
    );
    for (const f of sharedFindings) console.error(`  ${f.file}:${f.line}  "${f.specifier}" → "${f.replacement}"`);
  }
  console.error("`bun scripts/check-import-aliases.ts --fix` rewrites them.");
  process.exit(1);
} else {
  console.log("Imports use the apps' path aliases.");
}
