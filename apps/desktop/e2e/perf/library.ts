/** Libraries as they are after years: imported and lived in once per machine, and copied for each test. */
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeLibrary } from "../../sandbox/books";
import { launchReadAware, raBinary, REPO_ROOT, run } from "../readaware";
import { commitHistory } from "../seams";
import { PERF_CACHE } from "./books";
import { marks, sessions } from "./history";

/** Books in the large library: as many as readers have who report that the shelf is slow. */
export const LARGE_LIBRARY = 5_000;
/** Marks in the library with a history, over its first `MARKED_BOOKS` books. */
export const MARKS = 5_000;
const MARKED_BOOKS = 40;
/** Days with reading in it. */
const DAYS = 730;
/** Files handed to one `ra import`: a command line has a limited length. */
const BATCH = 1_000;

/**
 * A data directory for `launchReadAware({ data })`, made by `make` on first
 * use. It belongs to the `ra` that wrote it, so a build with another schema
 * makes its own.
 */
async function madeOnce(name: string, make: (dir: string) => Promise<void>): Promise<string> {
  const build = new Bun.CryptoHasher("sha256").update(readFileSync(raBinary())).digest("hex").slice(0, 12);
  const dir = join(PERF_CACHE, `${name}-${build}`);
  if (existsSync(dir)) return dir;
  // Under another name until complete, so a cut run is not taken for a library.
  const partial = `${dir}.${process.pid}`;
  mkdirSync(partial, { recursive: true });
  try {
    await make(partial);
    renameSync(partial, dir);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
  return dir;
}

/** A library of `count` books nobody has opened. */
export function largeLibrary(count = LARGE_LIBRARY): Promise<string> {
  return madeOnce(`library-${count}`, async (dir) => {
    const files = writeLibrary(PERF_CACHE, { count, chapters: 3, kilobytes: 6, megabytes: 0, seed: 1 });
    await run([raBinary(), "--data-dir", dir, "init"], REPO_ROOT);
    for (let at = 0; at < files.length; at += BATCH) {
      await run([raBinary(), "--data-dir", dir, "import", ...files.slice(at, at + BATCH)], REPO_ROOT);
    }
  });
}

/** The large library after two years of reading: thousands of marks, and sessions for every day. */
export function libraryWithHistory(): Promise<string> {
  return madeOnce("history", async (dir) => {
    const data = await largeLibrary();
    const listed = await run([raBinary(), "--data-dir", data, "books", "list", "--json"], REPO_ROOT);
    const ids = (JSON.parse(listed) as { books: { id: string }[] }).books.slice(0, MARKED_BOOKS).map(({ id }) => id);
    // The app itself writes the history, as it does for a reader.
    const app = await launchReadAware({ data, keepProfile: true });
    try {
      await commitHistory(app, marks(ids, MARKS));
      await commitHistory(app, sessions(ids, DAYS));
    } finally {
      await app.close();
    }
    cpSync(app.profile.dataDir, dir, { recursive: true });
    rmSync(app.profile.root, { recursive: true, force: true });
  });
}
