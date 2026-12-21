/**
 * Requires every release with an upgrade fixture to be in the mixed-version
 * matrix of `.github/workflows/compat.yml` (docs/development/testing.md):
 *
 * - its store against this one (`store`), from the store era on (v0.6.11,
 *   when the store moved into `crates/store`), since the mixed-version rounds
 *   compile the release's own store crate;
 * - its web sync client against this relay (`client`), together with v0.5.0,
 *   the oldest release that syncs.
 *
 * A release gets its upgrade fixture when it ships (the publishing skill), so
 * the fixture directory is the list of releases and there is no second one to
 * keep in step.
 *
 *   bun scripts/check-compat-matrix.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const WORKFLOW = ".github/workflows/compat.yml";
const FIXTURES = "crates/store/tests/upgrade/fixtures";
const OLDEST_SYNCING = "v0.5.0";
const FIRST_STORE_ERA = "v0.6.11";

/** `vX.Y.Z` as comparable numbers; null for anything else (a pre-release, a stray file). */
function release(tag: string): [number, number, number] | null {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function atLeast(tag: string, floor: string): boolean {
  const [a, b] = [release(tag)!, release(floor)!];
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return true;
}

type Matrix = Record<string, unknown>;
type Workflow = { jobs?: Record<string, { strategy?: { matrix?: Matrix } }> };

function matrixList(workflow: Workflow, job: string, axis: string): string[] {
  const values = workflow.jobs?.[job]?.strategy?.matrix?.[axis];
  if (!Array.isArray(values)) throw new Error(`${WORKFLOW} has no jobs.${job}.strategy.matrix.${axis} list`);
  return values.map(String);
}

const workflow = Bun.YAML.parse(readFileSync(join(ROOT, WORKFLOW), "utf8")) as Workflow;
const stores = matrixList(workflow, "store", "store");
const clients = matrixList(workflow, "relay", "client");
const releases = readdirSync(join(ROOT, FIXTURES)).filter((tag) => release(tag) !== null);

const missing: string[] = [];
for (const tag of releases) {
  if (atLeast(tag, FIRST_STORE_ERA) && !stores.includes(tag)) missing.push(`${tag} in jobs.store's \`store\` list`);
  if (atLeast(tag, OLDEST_SYNCING) && !clients.includes(tag)) missing.push(`${tag} in jobs.relay's \`client\` list`);
}
if (!clients.includes(OLDEST_SYNCING)) missing.push(`${OLDEST_SYNCING} in jobs.relay's \`client\` list`);

if (missing.length > 0) {
  console.error(`${WORKFLOW} leaves out released builds that have an upgrade fixture. Add:`);
  for (const line of missing) console.error(`  ${line}`);
  process.exit(1);
}
console.log(`${WORKFLOW} covers all ${releases.length} releases with an upgrade fixture.`);
