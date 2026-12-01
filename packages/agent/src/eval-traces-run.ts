/**
 * Export a trace dataset for error analysis.
 *
 *   bun run eval:traces                       # the installed app's store + latest eval bundles
 *   bun run eval:traces --store <read-aware.db> --per-suite 2 --seed 1
 *
 * Real traces come from the app's SQLite store, opened read-only (the app may
 * be running; its newest turns sit in the WAL, which a read-only connection
 * still sees). Eval traces are a seeded draw of completed runs, `--per-suite`
 * from each suite's newest bundle on the default eval configuration, chosen
 * without looking at their outcome. Replayed questions (`eval:replay` bundles)
 * join as replay traces and stand in for their originals in the reading order.
 * The order reads the current system first (`readingBlock` in trace-dataset).
 *
 * The store is read directly rather than through `ra`: the CLI has no
 * conversation surface, and this is a read-only developer export of
 * presentation rows (`ai_messages.parts_json`), not a business-state read.
 *
 * Output (git-ignored, holds private conversations and book text; never share
 * or send it to a provider without the reader's say-so):
 *   .eval/traces/<dataset-id>/traces.jsonl   one trace per line, in reading order
 *   .eval/traces/<dataset-id>/manifest.json  sources, cutoff, counts, seed
 * Annotations live in .eval/traces/annotations.json keyed by trace id (the
 * eval viewer's 错误分析 page writes them), so a later export never orphans them.
 */
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { EVAL_DEFAULT_PROVIDER, EVAL_DEFAULT_THINKING_LEVEL, evalDefaultModelId } from "./evals/model-config";
import {
  READING_BLOCKS,
  TRACE_DATASET_SCHEMA_VERSION,
  buildRealTraces,
  drawPerStratum,
  evalTraceFromRun,
  latestReplayRuns,
  latestRunsPerScenario,
  readingBlock,
  readingOrder,
  replayTraceFromRun,
  seededRandom,
  type EvalBundle,
  type EvalBundleVariant,
  type StoredBook,
  type StoredConversation,
  type RealTrace,
  type ReplayTrace,
  type StoredMessage,
  type Trace,
} from "./evals/trace-dataset";
import type { EvalRunRecord, JsonValue } from "./evals/types";

const repoRoot = resolve(import.meta.dir, "../../..");
const DEFAULT_STORE = join(homedir(), "Library/Application Support/com.readaware.app/read-aware.db");

const args = parseArgs({
  args: process.argv.slice(2),
  options: {
    store: { type: "string" },
    "per-suite": { type: "string", default: "2" },
    seed: { type: "string", default: "1" },
    out: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (args.values.help) {
  console.log(`Usage: bun run eval:traces [--store <read-aware.db>] [--per-suite <n>] [--seed <n>] [--out <dir>]
Exports real conversation traces, replays and a seeded draw of eval runs, current system first.
Default store: ${DEFAULT_STORE}`);
  process.exit(0);
}

function positiveInt(name: string, value: string | undefined): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`--${name} must be a non-negative integer`);
  return parsed;
}

const perSuite = positiveInt("per-suite", args.values["per-suite"]);
const seed = positiveInt("seed", args.values.seed);
const storePath = resolve(args.values.store ?? DEFAULT_STORE);
if (!existsSync(storePath)) throw new Error(`no store at ${storePath}`);

// ── Real traces ──
const exportedAt = new Date().toISOString();
const db = new Database(storePath, { readonly: true });
let conversations: StoredConversation[];
let messages: StoredMessage[];
let books: StoredBook[];
try {
  conversations = db.query<StoredConversation, []>("SELECT id, cleared_at AS clearedAt FROM ai_conversations").all();
  messages = db
    .query<StoredMessage, []>(
      `SELECT id, conversation_id AS conversationId, role, seq, content, created_at AS createdAt,
              attachments_json AS attachmentsJson, parts_json AS partsJson, error
         FROM ai_messages`,
    )
    .all();
  books = db
    .query<StoredBook, []>(
      `SELECT b.id, b.title, o.sha256 AS fileSha256
         FROM books b
         LEFT JOIN blob_objects o ON o.key = 'bookfile:' || b.id AND o.deleted_at IS NULL`,
    )
    .all();
} finally {
  db.close();
}
const real = buildRealTraces({ storeLabel: storePath, conversations, messages, books });

// ── Eval traces ──
const provider = EVAL_DEFAULT_PROVIDER;
const model = evalDefaultModelId(provider);
if (!model) throw new Error(`no default eval model for ${provider}`);
const config = { provider, model, thinkingLevel: EVAL_DEFAULT_THINKING_LEVEL };

interface BundleManifest {
  createdAt?: string;
  git?: { commit?: string };
  plan?: {
    suiteId?: string;
    variants?: EvalBundleVariant[];
    definitionMetadata?: { replay?: Record<string, JsonValue> };
    scenarios?: Array<{ id: string; description?: string }>;
  };
}

async function readBundle(directory: string): Promise<EvalBundle | undefined> {
  const manifestFile = Bun.file(join(directory, "manifest.json"));
  const runsFile = Bun.file(join(directory, "runs.jsonl"));
  if (!(await manifestFile.exists()) || !(await runsFile.exists())) return undefined;
  const manifest = (await manifestFile.json()) as BundleManifest;
  const suiteId = manifest.plan?.suiteId;
  if (!suiteId || !manifest.createdAt) return undefined;
  const records: EvalRunRecord[] = [];
  for (const line of (await runsFile.text()).split("\n")) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as EvalRunRecord);
    } catch {
      // A run interrupted mid-write leaves a truncated last line; it holds no complete run.
    }
  }
  return {
    name: basename(directory),
    suiteId,
    createdAt: manifest.createdAt,
    ...(manifest.git?.commit ? { commit: manifest.git.commit } : {}),
    variants: manifest.plan?.variants ?? [],
    scenarioDescriptions: new Map((manifest.plan?.scenarios ?? []).map((s) => [s.id, s.description ?? ""])),
    records,
    ...(manifest.plan?.definitionMetadata?.replay ? { replay: manifest.plan.definitionMetadata.replay } : {}),
  };
}

const bundleDirs = new Set<string>();
for (const root of [join(repoRoot, ".eval"), join(repoRoot, "packages/agent/.eval")]) {
  if (!existsSync(root)) continue;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === "traces") continue;
    if (entry.isDirectory() || entry.isSymbolicLink()) bundleDirs.add(realpathSync(join(root, entry.name)));
  }
}
const bundles = (await Promise.all([...bundleDirs].sort().map(readBundle))).filter(
  (bundle): bundle is EvalBundle => !!bundle,
);
const candidates = latestRunsPerScenario(bundles, config);
const random = seededRandom(seed);
const drawn = drawPerStratum(candidates, (c) => c.run.suiteId, perSuite, random);
const evals = drawn.map((c) => evalTraceFromRun(c.bundle, c.run)).filter((t): t is NonNullable<typeof t> => !!t);

// ── Replays ──
const originals = new Map<string, RealTrace>(real.map((trace) => [trace.id, trace]));
const replays = latestReplayRuns(bundles)
  .map((c) => replayTraceFromRun(c.bundle, c.run, originals))
  .filter((t): t is ReplayTrace => !!t && originals.has(t.replayOf));
for (const replay of replays) originals.get(replay.replayOf)!.supersededBy = replay.id;

// ── Write ──
const ordered = readingOrder([...real, ...replays, ...evals], random);
const datasetId = `traces-${exportedAt.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`;
const outDir = resolve(args.values.out ?? join(repoRoot, ".eval/traces", datasetId));
const lines = ordered.map((trace: Trace, index) => JSON.stringify({ order: index + 1, ...trace }));
await Bun.write(join(outDir, "traces.jsonl"), `${lines.join("\n")}\n`);

const firstToolRecord = real
  .filter((t) => t.toolsRecorded)
  .map((t) => t.createdAt)
  .sort()[0];
const manifest = {
  schemaVersion: TRACE_DATASET_SCHEMA_VERSION,
  datasetId,
  exportedAt,
  seed,
  /** Traces per reading block, in reading order (`readingBlock`). */
  blocks: Object.fromEntries(
    READING_BLOCKS.map((block) => [block, ordered.filter((trace) => readingBlock(trace) === block).length]),
  ),
  real: {
    store: storePath,
    /** The newest message the export saw; later turns are not in this dataset. */
    cutoff:
      messages
        .map((m) => m.createdAt)
        .sort()
        .reverse()[0] ?? null,
    traces: real.length,
    junkFlagged: real.filter((t) => t.signals.junk).length,
    withSelection: real.filter((t) => t.query.selections.length).length,
    withToolRecord: real.filter((t) => t.toolsRecorded).length,
    /** Real traces from here on are fully recorded (stepsRecorded) and read with the current system. */
    firstToolRecord: firstToolRecord ?? null,
    notes: [
      "Model, provider and prompt version are not stored with messages: they are unknown, not inferred.",
      "The reader position at send time is not stored with messages; selections are.",
      `Tool steps are stored only from ${firstToolRecord ?? "(never)"}; an earlier trace without tool steps may still have called tools.`,
      "Stored tool outputs are cut at 8000 characters (outputTruncated); the model saw the full value.",
    ],
  },
  replay: {
    traces: replays.length,
    bundles: [...new Set(latestReplayRuns(bundles).map((c) => c.bundle.name))],
    notes: [
      "Each replay asks the reader's question again of the current agent, in a fresh one-turn thread.",
      "The original stays in the file after the main order (supersededBy); annotate the replay.",
    ],
  },
  eval: {
    config,
    perSuite,
    /** Each scenario's newest completed run on this configuration is a candidate; perSuite are drawn per suite. */
    candidates: candidates.length,
    suites: [...new Set(candidates.map((c) => c.run.suiteId))].sort(),
    commits: [...new Set(drawn.map((c) => c.bundle.commit).filter(Boolean))],
    traces: evals.length,
    notes: ["Assertion results and reviews are omitted on purpose so they do not anchor annotation."],
  },
  annotations: join(repoRoot, ".eval/traces/annotations.json"),
};
await Bun.write(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

console.log(
  `${real.length} real traces (${manifest.real.junkFlagged} junk-flagged, ${manifest.real.withToolRecord} with tool steps), ` +
    `${replays.length} replays, ` +
    `${evals.length} eval traces from ${manifest.eval.suites.length} suites -> ${outDir}\n` +
    `reading order: ${READING_BLOCKS.map((block) => `${block} ${manifest.blocks[block]}`).join(", ")}`,
);
