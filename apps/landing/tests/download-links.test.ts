/**
 * The landing's download buttons have broken three times: they hung on the
 * rate-limited GitHub API (72f80da4), baked a version that was never tagged
 * and 404ed (b7c60a49), and showed iOS as "Coming soon" after the TestFlight
 * beta shipped (72a6dc81). The release side once stopped publishing the
 * Windows installer the button pointed at (709a2226). Every link must be a
 * version-less `releases/latest/download/` alias that the release workflow
 * actually uploads for a stable tag, and iOS must go to TestFlight.
 */
import { describe, expect, test } from "bun:test";
import { DOWNLOADS, REPO_URL, TESTFLIGHT_URL, type DownloadLink } from "../src/lib/releases";

type Step = { name?: string; id?: string; run?: string; with?: { files?: string } };
/** A job; one that calls a reusable workflow has no steps of its own. */
type Job = { steps?: Step[] };

const workflow = Bun.YAML.parse(
  await Bun.file(new URL("../../../.github/workflows/release.yml", import.meta.url)).text(),
) as { jobs: Record<string, Job> };

const ALIAS_PREFIX = `${REPO_URL}/releases/latest/download/`;

/** The desktop matrix's platforms, selected by a script in the tag-check step. */
function desktopPlatforms(): string[] {
  const select = workflow.jobs["marketplace-contract"]?.steps?.find((step) => step.id === "targets");
  return [...(select?.run ?? "").matchAll(/"platform":\s*"([a-z0-9-]+)"/g)].map((match) => match[1]!);
}

/** A shell `case` pattern such as `macos-*` against a matrix platform. */
const caseMatches = (pattern: string, platform: string) => new Bun.Glob(pattern).match(platform);

/**
 * The version-less aliases one job's scripts stage, read from the blocks that
 * only stable tags enter (`if [[ "$RELEASE_TAG" != *-* ]]`). A copy's
 * destination is the alias; `${{ matrix.platform }}` expands to every matrix
 * platform its enclosing `case` branch admits.
 */
function stagedAliases(job: Job, platforms: string[]): string[] {
  const aliases: string[] = [];
  for (const step of job.steps ?? []) {
    const blocks = (step.run ?? "").split(/^\s*if \[\[ "\$RELEASE_TAG" != \*-\* \]\]; then$/m).slice(1);
    for (const block of blocks) {
      let branch: string | null = null;
      for (const raw of block.split("\n")) {
        const line = raw.trim();
        if (line === "fi") break;
        const pattern = /^([a-z0-9*-]+)\)$/.exec(line);
        if (pattern) branch = pattern[1]!;
        const copy = /^cp\s+(?:"[^"]*"|\S+)\s+(?:"([^"]+)"|(\S+))$/.exec(line);
        if (!copy) continue;
        const name = (copy[1] ?? copy[2])!.split("/").pop()!;
        if (!name.includes("${{ matrix.platform }}")) {
          aliases.push(name);
          continue;
        }
        for (const platform of platforms) {
          if (branch && caseMatches(branch, platform)) aliases.push(name.replace("${{ matrix.platform }}", platform));
        }
      }
    }
  }
  return aliases;
}

/** The files a job's release-attach step uploads, as globs relative to the workspace. */
function attachedGlobs(job: Job): string[] {
  const attach = job.steps?.find((step) => step.name === "Attach to release");
  return (attach?.with?.files ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Stable-release aliases that a job both stages and attaches to the release. */
function uploadedAliases(): Set<string> {
  const platforms = desktopPlatforms();
  const uploaded = new Set<string>();
  for (const job of Object.values(workflow.jobs)) {
    const globs = attachedGlobs(job).map((glob) => new Bun.Glob(glob));
    for (const alias of stagedAliases(job, platforms)) {
      const staged = [alias, `release-assets/${alias}`];
      if (globs.some((glob) => staged.some((path) => glob.match(path)))) uploaded.add(alias);
    }
  }
  return uploaded;
}

const links = DOWNLOADS.flatMap((platform) =>
  [platform.primary, ...platform.extras]
    .filter((link): link is DownloadLink => link !== null)
    .map((link) => ({ platform: platform.id, link })),
);
const releaseLinks = links.filter(({ link }) => link.url !== TESTFLIGHT_URL);

describe("landing download links", () => {
  test("the release workflow is read as expected", () => {
    expect(desktopPlatforms()).toEqual(["macos-arm64", "macos-x64", "linux-x64", "windows-x64"]);
    expect(uploadedAliases().size).toBeGreaterThanOrEqual(releaseLinks.length);
  });

  test("every release link is a version-less latest-release alias", () => {
    for (const { link } of releaseLinks) {
      expect(link.url.startsWith(`${ALIAS_PREFIX}ReadAware-`)).toBe(true);
      const asset = link.url.slice(ALIAS_PREFIX.length);
      expect(asset).not.toContain("/");
      // No tag (v0.7.0), no bare version (0.7.0), no api.github.com lookup.
      expect(asset).not.toMatch(/(^|[-_.])v?\d+\.\d+(\.\d+)?([-.]|$)/);
      expect(link.url).not.toContain("api.github.com");
    }
  });

  test("every release link names an alias a stable release uploads", () => {
    const uploaded = uploadedAliases();
    for (const { link } of releaseLinks) {
      expect(uploaded, link.url).toContain(link.url.slice(ALIAS_PREFIX.length));
    }
  });

  test("every shipping platform has an installer, and iOS goes to TestFlight", () => {
    for (const platform of DOWNLOADS) {
      expect(platform.comingSoon ?? false).toBe(false);
      expect(platform.primary).not.toBeNull();
    }
    const ios = DOWNLOADS.find((platform) => platform.id === "ios");
    expect(ios?.primary?.url).toBe(TESTFLIGHT_URL);
    expect(TESTFLIGHT_URL).toMatch(/^https:\/\/testflight\.apple\.com\/join\/[A-Za-z0-9]+$/);
  });

  test("each link states its format instead of leaving it to the URL", () => {
    for (const { link } of releaseLinks) {
      expect(link.format).toBe(link.url.slice(link.url.lastIndexOf(".") + 1));
    }
    for (const { link } of links) {
      expect(link.format.trim()).not.toBe("");
      expect(link.format).not.toContain("/");
    }
  });
});
