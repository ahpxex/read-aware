/**
 * What the desktop e2e tests reach in the app: `bun run test:e2e:coverage`.
 *
 * Builds the app so that it counts what runs in it, runs the tests (all, or
 * those named: `bun run test:e2e:coverage reader`) and writes to
 * target/e2e-coverage/report.md, per part of the app, how much of it ran, the
 * controls nobody pressed and the functions nobody reached. `--report` writes
 * the report again from the last run.
 *
 * Istanbul counts because the webviews of macOS and Linux run JavaScriptCore:
 * V8's own coverage exists only on Windows and Android. What runs in a worker,
 * in the reader engine (foliate-js has the reader runtime suites) and in Rust
 * is not counted.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COVERAGE_DIR_ENV, type Hits } from "../e2e/coverage";
import { REPO_ROOT } from "../e2e/readaware";

const DIR = join(REPO_ROOT, "target/e2e-coverage");
const MAP = join(DIR, "map.json");
const REPORT = join(DIR, "report.md");

interface Position {
  line: number;
  column: number;
}
interface FileMap {
  fnMap: Record<string, { name: string; decl: { start: Position }; loc: { start: Position } }>;
  statementMap: Record<string, unknown>;
  branchMap: Record<string, { locations: unknown[] }>;
}
interface Missed {
  path: string;
  line: number;
  name: string;
}
interface Area {
  functions: [ran: number, all: number];
  branches: [ran: number, all: number];
  controls: [ran: number, all: number];
  missedControls: Missed[];
  missedFunctions: Missed[];
}

const args = process.argv.slice(2);
if (args.includes("--report")) report();
else process.exit(await collect(args));

async function collect(filters: string[]): Promise<number> {
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  const tests = Bun.spawn([process.execPath, "run", "test:e2e", ...filters], {
    cwd: join(REPO_ROOT, "apps/desktop"),
    env: {
      ...process.env,
      READAWARE_COVERAGE_MAP: MAP,
      [COVERAGE_DIR_ENV]: DIR,
      // The counted bundle takes more memory to build than Node allows itself.
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=8192`.trim(),
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  const status = await tests.exited;
  report();
  return status;
}

function report(): void {
  const files = JSON.parse(readFileSync(MAP, "utf8")) as Record<string, FileMap>;
  const ran = mergedHits();
  const areas = new Map<string, Area>();
  for (const [path, file] of Object.entries(files)) {
    const area = areaOf(path);
    const into = areas.get(area) ?? {
      functions: [0, 0],
      branches: [0, 0],
      controls: [0, 0],
      missedControls: [],
      missedFunctions: [],
    };
    areas.set(area, into);
    const source = readFileSync(join(REPO_ROOT, path), "utf8").split("\n");
    for (const [id, fn] of Object.entries(file.fnMap)) {
      const hit = ran[path]?.f.has(id) ?? false;
      const start = fn.decl.start;
      const control = controlOf(source, start);
      const name = control ?? nameOf(fn.name, source, start);
      count(into.functions, hit);
      if (control) count(into.controls, hit);
      if (!hit) (control ? into.missedControls : into.missedFunctions).push({ path, line: start.line, name });
    }
    for (const [id, branch] of Object.entries(file.branchMap)) {
      branch.locations.forEach((_, way) => count(into.branches, ran[path]?.b.has(`${id}:${way}`) ?? false));
    }
  }
  const sorted = [...areas].sort(([a], [b]) => a.localeCompare(b));
  const table = [
    "| Part | Functions | Branches | Controls |",
    "| --- | --- | --- | --- |",
    ...sorted.map(
      ([name, area]) => `| ${name} | ${share(area.functions)} | ${share(area.branches)} | ${share(area.controls)} |`,
    ),
    `| **All** | ${(["functions", "branches", "controls"] as const).map((kind) => share(total(sorted, kind))).join(" | ")} |`,
  ].join("\n");
  const list = (missed: Missed[]) =>
    missed.map(({ path, line, name }) => `- ${path}:${line} ${name}`).join("\n") || "- none";
  writeFileSync(
    REPORT,
    `# What the desktop e2e tests reach\n\n${table}\n${sorted
      .map(
        ([name, area]) =>
          `\n## ${name}\n\n### Controls nobody pressed\n\n${list(area.missedControls)}\n\n### Functions nobody reached\n\n${list(area.missedFunctions)}\n`,
      )
      .join("")}`,
  );
  console.log(`${table}\n\n${REPORT}`);
}

function mergedHits(): Record<string, { f: Set<string>; b: Set<string> }> {
  const merged: Record<string, { f: Set<string>; b: Set<string> }> = {};
  const dir = join(DIR, "hits");
  for (const name of readdirSync(dir)) {
    for (const [path, ran] of Object.entries(JSON.parse(readFileSync(join(dir, name), "utf8")) as Hits)) {
      merged[path] ??= { f: new Set(), b: new Set() };
      for (const id of ran.f) merged[path].f.add(id);
      for (const id of ran.b) merged[path].b.add(id);
    }
  }
  return merged;
}

/** `features/reader`, `domain`, `packages/ui`: what a path belongs to. */
function areaOf(path: string): string {
  const [root, workspace, , first = "", second = ""] = path.split("/");
  if (root === "packages") return `packages/${workspace}`;
  if (first === "features") return `features/${second}`;
  return first.includes(".") ? "app" : first;
}

/** `onClick` and the like when the function at `start` is written in that attribute. */
function controlOf(source: string[], start: Position): string | undefined {
  const before = `${source[start.line - 2] ?? ""}\n${(source[start.line - 1] ?? "").slice(0, start.column)}`;
  const attribute = /\b(on[A-Z]\w*)=\{\s*(?:async\s*)?$/.exec(before)?.[1];
  return attribute && `${attribute}: ${(source[start.line - 1] ?? "").trim().slice(0, 110)}`;
}

function nameOf(name: string, source: string[], start: Position): string {
  if (!name.startsWith("(anonymous")) return name;
  return (source[start.line - 1] ?? "").trim().slice(0, 110);
}

function count(into: [number, number], hit: boolean): void {
  into[1] += 1;
  if (hit) into[0] += 1;
}

function total(areas: [string, Area][], kind: "functions" | "branches" | "controls"): [number, number] {
  return areas.reduce<[number, number]>(([ran, all], [, area]) => [ran + area[kind][0], all + area[kind][1]], [0, 0]);
}

function share([ran, all]: [number, number]): string {
  return all === 0 ? "" : `${Math.round((ran / all) * 100)}% (${ran}/${all})`;
}
