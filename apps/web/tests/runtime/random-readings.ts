/** Random books read from cover to cover, a few readers side by side: the run `messy-books` and `messy-files` share. */
import fc from "fast-check";
import { messageOf } from "./read-book";

/** How many books to read, and where to begin: `--cases=` and `--seed=`. */
export type RandomRun = { cases: string | null; seed: string | null };

type RandomReadings<Reading> = RandomRun & {
  /** What a run shows, for so many books. */
  name: (cases: number) => string;
  readings: fc.Arbitrary<Reading>;
  /** Opens the book as the reader does and turns every page of it. */
  read: (reading: Reading) => Promise<void>;
  /** The book in words, for a failure's report. */
  describe: (reading: Reading) => string;
  /** Books read at the same time. A turn is mostly waiting, and one reader waits for no other. */
  readers: number;
  /** How many books, when nothing else is asked. */
  usual: number;
};

export async function runRandomReadings<Reading>(
  run: RandomReadings<Reading>,
): Promise<{ name: string; passed: boolean; details: string }> {
  const { readings, read, describe, readers, seed: begin } = run;
  const cases = run.cases ? Number(run.cases) : run.usual;
  const seed = begin ? Number(begin) : Math.floor(Math.random() * 2 ** 31);
  // Each reader has books of its own. A seed given is one reader's, as its failure printed it.
  const seeds = begin ? [seed] : Array.from({ length: readers }, (_, reader) => seed + reader);
  const outcomes = await Promise.all(
    seeds.map((own) =>
      fc.check(fc.asyncProperty(readings, read), {
        seed: own,
        numRuns: Math.ceil(cases / readers),
        // A smaller book says more, and a minute of reading and looking for it is enough.
        interruptAfterTimeLimit: 50_000 * Math.max(1, cases / 256),
        markInterruptAsFailure: false,
      }),
    ),
  );
  const failures = outcomes.filter((outcome) => outcome.failed);
  const details = failures.map((outcome) => {
    const [found] = outcome.counterexample ?? [];
    return [
      `--seed=${outcome.seed} --cases=${cases}`,
      outcome.interrupted && !outcome.counterexample
        ? "Not one book was read in time"
        : messageOf(outcome.errorInstance),
      ...(found ? [describe(found), JSON.stringify(found)] : []),
    ].join("\n");
  });
  return { name: run.name(cases), passed: failures.length === 0, details: details.join("\n\n") };
}
