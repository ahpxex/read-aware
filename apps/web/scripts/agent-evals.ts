/**
 * Agent evals on the app's headless host.
 *
 *   bun run eval:agent <suite> [eval options]   # from the repo root or packages/agent
 *   bun run eval:all [eval options]             # every behavior suite, then every real-book suite
 *   bun run eval:snapshots [slug…]              # rewrite the eval books' snapshots from the app's extraction
 *   bun run eval:replay [dataset-dir] [eval options]  # ask the current agent a trace dataset's real questions again
 *
 * The books of the real-book suites are opened, parsed, extracted, searched and
 * located by the app's own code over a headless shell (tests/headless). Before
 * anything runs, each book's snapshot — the data scenarios are written against —
 * is compared with what the app extracts now; a stale snapshot stops the run.
 */
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { realBookSlugs, realBookSnapshotFile } from "@read-aware/agent/evals/books";
import { installEvalHost } from "@read-aware/agent/evals/host";
import { addEvalBooks, createAppEvalHost, extractEvalBook, readEvalBookSnapshot } from "../tests/headless/eval-host";
import { installHeadlessShell } from "../tests/headless/shell";

const args = process.argv.slice(2);
const shell = await installHeadlessShell();
addEvalBooks(shell);

if (args[0] === "snapshots") {
  const only = args.slice(1);
  for (const slug of realBookSlugs().filter((entry) => !only.length || only.includes(entry))) {
    const snapshot = await extractEvalBook(slug);
    writeFileSync(realBookSnapshotFile(slug), `${JSON.stringify(snapshot)}\n`);
    const blocks = snapshot.chapters.reduce((sum, chapter) => sum + chapter.blocks.length, 0);
    console.log(`${slug}: ${snapshot.chapters.length} chapters, ${blocks} blocks, ${snapshot.contentVersion}`);
  }
  process.exit(0);
}

const stale: string[] = [];
for (const slug of realBookSlugs()) {
  const stored = readEvalBookSnapshot(slug);
  // A book without a snapshot is not read through the app yet.
  if (stored && JSON.stringify(stored) !== JSON.stringify(await extractEvalBook(slug))) stale.push(slug);
}
if (stale.length) {
  console.error(
    `The app no longer extracts ${stale.join(", ")} as the snapshot records. Scenarios are written against the snapshot: ` +
      "review what changed, then run `bun run eval:snapshots` in apps/web and re-derive any chapter coordinates.",
  );
  process.exit(1);
}

installEvalHost(createAppEvalHost(shell));
// Scenarios are built from the snapshots just verified: load them only now.
const { runEvalCli } = await import("@read-aware/agent/evals/cli");

if (args[0] === "replay") {
  const { buildReplayPlan, REPLAY_SUITE_ID } = await import("@read-aware/agent/evals/replay");
  const tracesRoot = resolve(import.meta.dir, "../../../.eval/traces");
  const explicit = args[1] && !args[1].startsWith("-") ? resolve(args[1]) : undefined;
  const latest = existsSync(tracesRoot)
    ? readdirSync(tracesRoot)
        .filter((name) => name.startsWith("traces-"))
        .sort()
        .reverse()[0]
    : undefined;
  const datasetDir = explicit ?? (latest ? join(tracesRoot, latest) : undefined);
  if (!datasetDir || !existsSync(join(datasetDir, "traces.jsonl"))) {
    console.error("No trace dataset: run `bun run eval:traces` first, or pass its directory.");
    process.exit(1);
  }
  type DatasetTrace = import("@read-aware/agent/evals/traces").Trace;
  const traces = (await Bun.file(join(datasetDir, "traces.jsonl")).text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as DatasetTrace)
    .filter((trace): trace is Extract<DatasetTrace, { source: "real" }> => trace.source === "real");
  const datasetId = datasetDir.split("/").pop()!;
  const plan = buildReplayPlan(traces, { id: datasetId, dir: datasetDir });
  const reasons = new Map<string, number>();
  for (const skip of plan.skipped) reasons.set(skip.reason, (reasons.get(skip.reason) ?? 0) + 1);
  console.log(
    `Replay ${datasetId}: ${plan.suite.scenarios.length} replayable, ${plan.skipped.length} skipped (` +
      [...reasons].map(([reason, count]) => `${reason} ${count}`).join(", ") +
      ")",
  );
  const rest = args.slice(explicit ? 2 : 1);
  await runEvalCli([REPLAY_SUITE_ID, ...rest], {
    suite: plan.suite,
    definitionMetadata: plan.definitionMetadata,
  });
  process.exit(process.exitCode ?? 0);
}
// `all` is both groups in turn; everything else is the eval CLI's own argument list.
if (args[0] === "all" && !args.includes("--help") && !args.includes("-h")) {
  await runEvalCli(["behavior", ...args.slice(1)]);
  await runEvalCli(["realbook", ...args.slice(1)]);
} else await runEvalCli(args[0] === "all" ? ["--help"] : args);
process.exit(process.exitCode ?? 0);
