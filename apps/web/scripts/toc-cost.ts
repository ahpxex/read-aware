/**
 * What preparing a book with a large navigation costs, measured on the real
 * code paths.
 *
 *   bun scripts/toc-cost.ts                                    # both scenarios, 200/400/800
 *   bun scripts/toc-cost.ts --sizes 400,800 --json before.json
 *   bun scripts/toc-cost.ts --sizes 400,800 --json after.json --compare before.json
 *
 * Two scenarios:
 *
 * - `coverage` — `ensureUsableToc` on an EPUB-shaped book with one navigation
 *   entry per section. It answers "does the book's own navigation cover half
 *   the linear spine?" by comparing every section with every entry
 *   (`sections.findIndex` with `fileOf(section.id)` inside the callback).
 * - `chapter-map` — `buildChapterMap` on a real `EPUB` built from the shared
 *   collection fixture. It resolves every entry through `EPUB.resolveHref`,
 *   which scans the spine and calls `decodeURI(path)` once per section
 *   compared.
 *
 * Reported per size: how many sections were read (deterministic and machine
 * independent), the median wall time, and the longest stretch without a task
 * boundary. A timer cannot fire while one synchronous run is under way, so that
 * stretch is the window in which the webview can neither paint nor dispatch
 * input — the user-visible freeze, not merely the cost.
 *
 * Wall time depends on the machine: the same code measured 12.5 s and 50.7 s on
 * one machine an hour apart. Read the section reads first, the time second, and
 * compare two reports produced the same way rather than two machines.
 *
 * The real collection this came from is 6 696 sections and 6 743 navigation
 * entries; `--sizes 6696` reproduces that scale (one entry per section, which is
 * the worst case: half the spine scanned per entry, on average).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { buildChapterMap } from "../foliate-js/src/chapter-map.js";
import { EPUB } from "../foliate-js/src/epub.js";
import { ensureUsableToc } from "../src/features/reader/lib/toc-synthesis";
import { collectionArchive } from "../tests/fixtures/foliate-collection.js";
import { withDom } from "../tests/helpers/foliate-dom.js";

const argv = process.argv.slice(2);
const flags = new Map<string, string>();
for (let index = 0; index < argv.length; index++) {
  const arg = argv[index]!;
  if (arg.startsWith("--")) flags.set(arg, argv[++index] ?? "");
}

const sizes = (flags.get("--sizes") ?? "200,400,800")
  .split(",")
  .map(Number)
  .filter((value) => Number.isInteger(value) && value > 0);
const rounds = Math.max(1, Number(flags.get("--rounds") ?? 3));
const scenarios = (flags.get("--scenario") ?? "coverage,chapter-map").split(",");
const jsonPath = flags.get("--json");
const comparePath = flags.get("--compare");

if (!sizes.length) {
  console.error("No sizes given. Try --sizes 200,400,800,6696");
  process.exit(2);
}

type Scenario = "coverage" | "chapter-map";
type Run = { elapsedMs: number; sectionReads: number; entries: number; longestStallMs: number; boundaries: number };
type Sample = {
  scenario: Scenario;
  sections: number;
  entries: number;
  sectionReads: number;
  elapsedMs: number;
  longestStallMs: number;
  boundaries: number;
};
type Report = {
  generatedAt: string;
  environment: { runtime: string; platform: string; arch: string };
  samples: Sample[];
};

/**
 * Counts the turns of the event loop while `run` is under way. A run that never
 * yields leaves this at zero and reports one stall as long as the run itself.
 */
class TaskBoundaryProbe {
  #timer: ReturnType<typeof setTimeout> | undefined;
  #started = 0;
  #last = 0;
  #longest = 0;
  #ticks = 0;

  begin(): void {
    this.#started = this.#last = performance.now();
    this.#longest = 0;
    this.#ticks = 0;
    this.#arm();
  }
  #arm(): void {
    this.#timer = setTimeout(() => {
      const now = performance.now();
      this.#longest = Math.max(this.#longest, now - this.#last);
      this.#last = now;
      this.#ticks++;
      this.#arm();
    }, 0);
  }
  end(): { elapsedMs: number; longestStallMs: number; boundaries: number } {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    const now = performance.now();
    // No turn at all means the whole run was one stall; otherwise the tail.
    this.#longest = Math.max(this.#longest, now - this.#last);
    return { elapsedMs: now - this.#started, longestStallMs: this.#longest, boundaries: this.#ticks };
  }
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

function aggregate(scenario: Scenario, sections: number, runs: Run[]): Sample {
  const last = runs[runs.length - 1]!;
  return {
    scenario,
    sections,
    entries: last.entries,
    // Deterministic, so every round reports the same number.
    sectionReads: last.sectionReads,
    elapsedMs: median(runs.map((run) => run.elapsedMs)),
    longestStallMs: Math.max(...runs.map((run) => run.longestStallMs)),
    boundaries: Math.min(...runs.map((run) => run.boundaries)),
  };
}

/** An EPUB-shaped book: file-path hrefs, a string `splitTOCHref`, one entry per section. */
function coverageBook(count: number): {
  book: Parameters<typeof ensureUsableToc>[0];
  reads: () => number;
  reset: () => void;
} {
  let sectionReads = 0;
  const hrefOf = (index: number) => `text/${String(index).padStart(4, "0")}.xhtml`;
  const sections = Array.from({ length: count }, (_, index) => {
    const id = hrefOf(index);
    const section = {
      id,
      linear: "yes" as const,
      size: 2_000,
      // The coverage pass decides from hrefs: nothing may parse a section.
      createDocument: () => {
        throw new Error("the coverage pass must not parse sections");
      },
    };
    Object.defineProperty(section, "id", {
      get: () => {
        sectionReads++;
        return id;
      },
      enumerable: true,
      configurable: true,
    });
    return section;
  });
  const toc = sections.map((_, index) => ({ label: `第${index}章`, href: hrefOf(index) }));
  return {
    book: {
      toc,
      sections,
      splitTOCHref: (href: string): [string, string?] => {
        const [path, hash] = href.split("#");
        return [decodeURI(path!), hash];
      },
      getSectionHref: (index: number) => hrefOf(index),
    },
    reads: () => sectionReads,
    reset: () => {
      sectionReads = 0;
    },
  };
}

async function measureCoverage(sections: number): Promise<Run[]> {
  const { book, reads, reset } = coverageBook(sections);
  const runs: Run[] = [];
  for (let round = 0; round < rounds; round++) {
    reset();
    const probe = new TaskBoundaryProbe();
    probe.begin();
    await ensureUsableToc(book, { persisted: null });
    const { elapsedMs, longestStallMs, boundaries } = probe.end();
    runs.push({ elapsedMs, longestStallMs, boundaries, sectionReads: reads(), entries: sections });
  }
  return runs;
}

async function measureChapterMap(sections: number): Promise<Run[]> {
  return withDom(async () => {
    const book = await new EPUB(collectionArchive(sections)).init();
    try {
      let sectionReads = 0;
      for (const section of book.sections) {
        const id = section.id;
        Object.defineProperty(section, "id", {
          get: () => {
            sectionReads++;
            return id;
          },
          enumerable: true,
          configurable: true,
        });
      }
      const runs: Run[] = [];
      for (let round = 0; round < rounds; round++) {
        sectionReads = 0;
        const probe = new TaskBoundaryProbe();
        probe.begin();
        const map = await buildChapterMap(book);
        const { elapsedMs, longestStallMs, boundaries } = probe.end();
        runs.push({
          elapsedMs,
          longestStallMs,
          boundaries,
          sectionReads,
          entries: map.entries.length,
        });
      }
      return runs;
    } finally {
      book.destroy();
    }
  });
}

const ms = (value: number): string => (value >= 1_000 ? `${(value / 1_000).toFixed(1)} s` : `${value.toFixed(1)} ms`);

function printTable(samples: Sample[]): void {
  console.log("| scenario | sections | entries | section reads | median time | longest stall | task boundaries |");
  console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const sample of samples)
    console.log(
      `| ${sample.scenario} | ${sample.sections} | ${sample.entries} | ${sample.sectionReads} | ` +
        `${ms(sample.elapsedMs)} | ${ms(sample.longestStallMs)} | ${sample.boundaries} |`,
    );
}

function printComparison(before: Report, after: Report): void {
  const key = (sample: Sample) => `${sample.scenario}@${sample.sections}`;
  const prior = new Map(before.samples.map((sample) => [key(sample), sample]));
  console.log("| scenario | sections | section reads | median time | longest stall |");
  console.log("| --- | ---: | --- | --- | --- |");
  for (const sample of after.samples) {
    const was = prior.get(key(sample));
    if (!was) {
      console.log(
        `| ${sample.scenario} | ${sample.sections} | (not in the baseline) ${sample.sectionReads} | ` +
          `${ms(sample.elapsedMs)} | ${ms(sample.longestStallMs)} |`,
      );
      continue;
    }
    const speedup = sample.elapsedMs ? was.elapsedMs / sample.elapsedMs : 0;
    console.log(
      `| ${sample.scenario} | ${sample.sections} | ${was.sectionReads} → ${sample.sectionReads} | ` +
        `${ms(was.elapsedMs)} → ${ms(sample.elapsedMs)} (${speedup.toFixed(1)}×) | ` +
        `${ms(was.longestStallMs)} → ${ms(sample.longestStallMs)} |`,
    );
  }
}

async function main(): Promise<void> {
  const samples: Sample[] = [];
  for (const size of sizes) {
    if (scenarios.includes("coverage")) samples.push(aggregate("coverage", size, await measureCoverage(size)));
    if (scenarios.includes("chapter-map"))
      samples.push(aggregate("chapter-map", size, await measureChapterMap(size)));
  }

  const report: Report = {
    generatedAt: new Date().toISOString(),
    environment: {
      runtime: (process.versions as { bun?: string }).bun
        ? `bun ${(process.versions as { bun?: string }).bun}`
        : `node ${process.version}`,
      platform: process.platform,
      arch: process.arch,
    },
    samples,
  };

  const { runtime, platform, arch } = report.environment;
  console.log(`\n${runtime} · ${platform}/${arch} · ${rounds} run(s)\n`);
  printTable(samples);
  if (jsonPath) {
    writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\nWrote ${jsonPath}`);
  }
  if (comparePath) {
    const before = JSON.parse(readFileSync(comparePath, "utf8")) as Report;
    console.log(`\n### Before → after (${before.generatedAt} → ${report.generatedAt})\n`);
    printComparison(before, report);
  }
}

await main();
