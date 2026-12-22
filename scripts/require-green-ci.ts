/**
 * Holds a release until the `ci` workflow has passed on the very commit being
 * released, and refuses it when that run failed. Run by the `tested` job of
 * .github/workflows/release.yml, which every job that builds or publishes
 * waits for: four releases up to v0.7.1 went out while ci was red for their
 * commit, because nothing connected the two.
 *
 * bun scripts/require-green-ci.ts <commit sha>
 *
 * Environment: GITHUB_REPOSITORY and GITHUB_TOKEN (actions: read), as a
 * workflow provides them. A failed run that is re-run and passes counts as
 * passed; re-run the release's failed jobs after that.
 */
const WORKFLOW = "ci.yml";
const POLL_MS = 30_000;
/** ci starts within seconds of the push; without a run by then, the commit was never pushed to main. */
const START_DEADLINE_MS = 10 * 60_000;
/** Longer than ci's longest job may take (its `timeout-minutes`), queueing included. */
const FINISH_DEADLINE_MS = 120 * 60_000;

/** What the check reads of a workflow run. */
export interface CiRun {
  status: string;
  conclusion: string | null;
  created_at: string;
  html_url: string;
}

export type Verdict =
  | { kind: "passed"; run: CiRun }
  | { kind: "refused"; reason: string }
  | { kind: "wait"; reason: string };

/** What a commit's ci runs say about releasing it, `waitedMs` after the check began. */
export function verdict(runs: readonly CiRun[], waitedMs: number): Verdict {
  // The latest run speaks for the commit; an older one may have been superseded by a manual run.
  const run = [...runs].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  if (!run)
    return waitedMs >= START_DEADLINE_MS
      ? { kind: "refused", reason: "ci never ran on this commit: push it to main before its tag" }
      : { kind: "wait", reason: "ci has not started on this commit" };
  if (run.status !== "completed")
    return waitedMs >= FINISH_DEADLINE_MS
      ? { kind: "refused", reason: `ci did not finish in time: ${run.html_url}` }
      : { kind: "wait", reason: `ci is ${run.status.replaceAll("_", " ")}: ${run.html_url}` };
  if (run.conclusion === "success") return { kind: "passed", run };
  return { kind: "refused", reason: `ci ended with "${run.conclusion}" on this commit: ${run.html_url}` };
}

async function runsOf(repository: string, sha: string, token: string): Promise<CiRun[]> {
  const url = `https://api.github.com/repos/${repository}/actions/workflows/${WORKFLOW}/runs?head_sha=${sha}&per_page=100`;
  const response = await fetch(url, {
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}: ${await response.text()}`);
  return ((await response.json()) as { workflow_runs: CiRun[] }).workflow_runs;
}

if (import.meta.main) {
  const sha = process.argv[2];
  const { GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token } = process.env;
  if (!sha || !/^[0-9a-f]{40}$/.test(sha) || !repository || !token) {
    console.error("Usage: GITHUB_REPOSITORY=… GITHUB_TOKEN=… bun scripts/require-green-ci.ts <commit sha>");
    process.exit(2);
  }
  const started = Date.now();
  let said = "";
  for (;;) {
    let result: Verdict;
    try {
      result = verdict(await runsOf(repository, sha, token), Date.now() - started);
    } catch (error) {
      // GitHub failing to answer says nothing about the commit; ask again until the deadline.
      if (Date.now() - started >= FINISH_DEADLINE_MS) throw error;
      result = { kind: "wait", reason: `could not read the runs (${String(error)})` };
    }
    if (result.kind === "passed") {
      console.log(`ci passed on ${sha}: ${result.run.html_url}`);
      break;
    }
    if (result.kind === "refused") {
      console.error(`Not releasing ${sha}: ${result.reason}`);
      process.exit(1);
    }
    if (result.reason !== said) console.log(`Waiting: ${result.reason}`);
    said = result.reason;
    await Bun.sleep(POLL_MS);
  }
}
