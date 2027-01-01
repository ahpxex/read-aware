/**
 * Files of every format besides EPUB that are not what they should be, read
 * from cover to cover: `messy-books.ts` for the rest of the shelf. Each fault
 * of each format comes by itself (`messy-format-kinds`), and then books with a
 * few at once and files with their bytes damaged at random (`messy-files`).
 *
 * `--only=pdf` or `--only="pdf lostPage"` reads those faults alone. Of the
 * random files, `--cases=` reads more, `--seed=` the same again and
 * `--only=pdf` those of one format.
 */
import { KNOWN_MESSY_FILES } from "@tests/helpers/known-messy-files";
import {
  describeMessyFile,
  messyFileOf,
  messyFileReading,
  type MessyFileReading,
} from "@tests/helpers/messy-file-arbitrary";
import { PLAIN_TEXT } from "@tests/helpers/messy-text";
import { formatOf, FORMAT_NAMES } from "@tests/helpers/messy-formats";
import { runRandomReadings, type RandomRun } from "./random-readings";
import { messageOf, NARROW, NotOpened, readThrough, WIDE } from "./read-book";

type Result = { name: string; passed: boolean; details?: string };

/** Books read at the same time. */
const READERS = 12;

/** Reads the file as the reader does; one that holds nothing to read must say so when it is opened. */
async function read(reading: MessyFileReading): Promise<void> {
  const { name, type, bytes, words, hopeless } = await messyFileOf(reading);
  const file = new File([bytes as BlobPart], name, type ? { type } : {});
  let opened = true;
  await readThrough(file, reading, words).catch((error: unknown) => {
    if (!(hopeless && error instanceof NotOpened)) throw error;
    opened = false;
  });
  if (hopeless === true && opened) throw new Error("The file was opened, and there is nothing in it to read");
}

/** Each fault by itself in every mode, and the files that could not be read before. */
export async function runMessyFormatKinds(only: string | null): Promise<Result[]> {
  const kinds = FORMAT_NAMES.flatMap((format) =>
    ["sound", ...Object.keys(formatOf(format).faults)].flatMap((fault) =>
      (["paginated-single", "scroll", "paginated-double"] as const).map((mode): [string, MessyFileReading] => [
        `${format} ${fault} (${mode})`,
        {
          ...{ format, text: PLAIN_TEXT, faults: fault === "sound" ? [] : [fault], damage: null, mode },
          ...(mode === "paginated-double" ? WIDE : NARROW),
        },
      ]),
    ),
  );
  const wanted = [...kinds, ...Object.entries(KNOWN_MESSY_FILES)].filter(([name]) => !only || name.includes(only));
  const next = wanted.values();
  const results: Result[] = [];
  await Promise.all(
    Array.from({ length: READERS }, async () => {
      for (const [name, reading] of next)
        try {
          await read(reading);
          results.push({ name, passed: true });
        } catch (error) {
          results.push({ name, passed: false, details: `${messageOf(error)}\n${describeMessyFile(reading)}` });
        }
    }),
  );
  return results;
}

export const runMessyFiles = async ({ only, ...run }: RandomRun & { only: string | null }): Promise<Result[]> => [
  await runRandomReadings({
    ...run,
    name: (cases) => `${cases} random files are read from cover to cover and back, or say that they cannot be`,
    readings: only ? messyFileReading.filter(({ format }) => format === only) : messyFileReading,
    read,
    describe: describeMessyFile,
    readers: READERS,
    usual: 96,
  }),
];
