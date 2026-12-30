/**
 * A picture of every screen, and what changed since another version:
 *
 *   bun run shots                      the desktop, the iOS simulator and the Android emulator
 *   bun run shots desktop ios          only these
 *   bun run shots --against HEAD~3     compared with that commit, which is built and
 *                                      walked too unless its pictures are there already
 *   bun run shots --looks en,de-dark   other languages and themes than each walk's own
 *   bun run shots --report             the page again, from pictures taken before
 *   bun run shots --notes changes.json a page to hand to someone: the screens named
 *                                      there, with what is said about them (shots-notes.ts)
 *
 * A set of pictures belongs to a commit, or to a commit with the changes on top
 * of it, and stays in target/shots/sets; taking other devices or looks of the
 * same version adds to it. Without --against the page compares
 * with the last set taken of any of the same devices. It is for looking at:
 * no picture ever fails a test.
 *
 * The pictures come from walks through the app: those in e2e/shots, and
 * the phones' e2e/phone-layout.ts, which also measures what it sees.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Prepared } from "@ahpx/understudy";
import { PREPARED_ENV } from "@ahpx/understudy";
import { prepareAndroid, prepareIos, steadyStatusBar } from "../e2e/mobile";
import { type Look, LOOKS_ENV, lookName, parseLooks, SHOTS_ENV } from "../e2e/pictures";
import { prepare as prepareDesktop, REPO_ROOT, run } from "../e2e/readaware";
import { readNotes, writeNotes } from "./shots-notes";
import { type PictureSet, writeComparison } from "./shots-report";
import { allSets, covers, keep, partsOf } from "./shots-sets";

const DESKTOP = join(REPO_ROOT, "apps/desktop");
const DIR = join(REPO_ROOT, "target/shots");
const SETS = join(DIR, "sets");

/** One long and one other script, light and dark, beside English: what most often shows a careless change. */
const LOOKS: Look[] = [
  { language: "en", theme: "light" },
  { language: "zh-Hans", theme: "dark" },
  { language: "de", theme: "light" },
];

/** `pictures` is the directory a device's pictures are in, inside a set. */
const DEVICES = {
  desktop: {
    pictures: "desktop",
    walks: ["e2e/shots/desktop.e2e.ts", "e2e/shots/plugins.e2e.ts"],
    prepare: prepareDesktop,
  },
  ios: { pictures: "ios-simulator", walks: ["e2e/ios/layout.e2e.ts"], prepare: prepareIos },
  android: { pictures: "android-emulator", walks: ["e2e/android/layout.e2e.ts"], prepare: prepareAndroid },
} as const;
type Device = keyof typeof DEVICES;

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    against: { type: "string" },
    looks: { type: "string" },
    report: { type: "boolean" },
    notes: { type: "string" },
    /** Take the pictures of this checkout into this directory and stop: how a run has another version walked. */
    into: { type: "string" },
  },
});
const unknown = positionals.filter((name) => !(name in DEVICES));
if (unknown.length > 0) throw new Error(`No device "${unknown[0]}": name ${Object.keys(DEVICES).join(", ")}`);
const devices = (positionals.length > 0 ? positionals : Object.keys(DEVICES)) as Device[];
const looks = options.looks ? parseLooks(options.looks) : LOOKS;

/** The notes to write a page of; a path is from the root of the repository. Read first: a mistake in them should not cost a walk. */
const notesFile = options.notes && resolve(REPO_ROOT, options.notes);
const notes = notesFile ? readNotes(notesFile) : undefined;

const git = async (...args: string[]) => (await run(["git", ...args], REPO_ROOT)).trim();

/** The commit checked out here and, when files differ from it, a name for how they do. */
async function thisVersion(): Promise<Omit<PictureSet, "taken" | "walks">> {
  const commit = await git("rev-parse", "--short=9", "HEAD");
  const subject = await git("log", "-1", "--format=%s");
  const added = (await git("ls-files", "--others", "--exclude-standard")).split("\n").filter(Boolean);
  const contents = added.map((file) => `${file} ${Bun.hash(readFileSync(join(REPO_ROOT, file)))}`);
  const changed = [await git("diff", "HEAD"), ...contents].join("\n").trim();
  if (!changed) return { name: commit, commit, subject, changed: false };
  return { name: `${commit}-${Bun.hash(changed).toString(16).slice(0, 6)}`, commit, subject, changed: true };
}

/** Builds for `devices` one after another (the phones share a frontend bundle), then walks all of them at once. */
async function takePictures(dir: string): Promise<boolean> {
  mkdirSync(dir, { recursive: true });
  const prepared: Prepared[] = [];
  const steady: (() => Promise<void>)[] = [];
  try {
    for (const device of devices) prepared.push(await DEVICES[device].prepare((line) => console.log(line)));
    for (const device of devices) if (device !== "desktop") steady.push(await steadyStatusBar(device));
    const walk = async (device: Device, file: string, worn: Look[]) => {
      const names = worn.map(lookName).join(",");
      const started = performance.now();
      const test = Bun.spawn([process.execPath, "test", "--timeout=180000", join(DESKTOP, file)], {
        cwd: DESKTOP,
        env: { ...process.env, [PREPARED_ENV]: "1", [SHOTS_ENV]: dir, [LOOKS_ENV]: names },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [status, output, errors] = await Promise.all([
        test.exited,
        new Response(test.stdout).text(),
        new Response(test.stderr).text(),
      ]);
      const seconds = ((performance.now() - started) / 1000).toFixed(0);
      console.log(`${device} ${names}: ${status === 0 ? "done" : "some screens are missing"} in ${seconds} s`);
      if (status !== 0) console.log(`${output}\n${errors}`.trim().replace(/^/gm, "  "));
      return status === 0;
    };
    // A simulator shows one app; the desktop has room for one per look and walk.
    const walks = devices.flatMap((device) =>
      DEVICES[device].walks.flatMap((file) =>
        device === "desktop" ? looks.map((look) => walk(device, file, [look])) : [walk(device, file, looks)],
      ),
    );
    return (await Promise.all(walks)).every(Boolean);
  } finally {
    for (const undo of steady) await undo().catch((error: unknown) => console.warn("The status bar stays set:", error));
    for (const done of prepared.reverse()) await done.stop?.();
  }
}

/** What the pictures of each device asked for depend on besides the app: the walk itself, and how it takes them. */
const WALKS = Object.fromEntries(
  devices.map((device) => {
    const { pictures, walks } = DEVICES[device];
    const files = [...walks, "e2e/phone-layout.ts", "e2e/pictures.ts", "e2e/screens.ts"];
    return [pictures, Bun.hash(files.map((file) => readFileSync(join(DESKTOP, file), "utf8")).join("\0")).toString(16)];
  }),
);

/**
 * Has another commit walked by today's walk: its source in a checkout of its
 * own, with the tests of this one over it, so that both sets show the same
 * screens. The words the walk presses come from that source's own catalogs.
 */
async function walkCommit(commit: string, into: string): Promise<void> {
  const source = join(DIR, "source");
  if (existsSync(source)) await git("worktree", "remove", "--force", source);
  await git("worktree", "add", "--detach", source, commit);
  try {
    await run([process.execPath, "install", "--frozen-lockfile"], source);
    for (const part of ["e2e", "scripts", "sandbox"]) {
      const place = join(source, "apps/desktop", part);
      rmSync(place, { recursive: true, force: true });
      cpSync(join(DESKTOP, part), place, { recursive: true });
    }
    const driver = join(source, "apps/desktop/node_modules/@ahpx/understudy");
    rmSync(driver, { recursive: true, force: true });
    symlinkSync(join(DESKTOP, "node_modules/@ahpx/understudy"), driver);
    const walk = Bun.spawn(
      [
        process.execPath,
        join(source, "apps/desktop/scripts/shots.ts"),
        ...devices,
        "--into",
        into,
        "--looks",
        looks.map(lookName).join(","),
      ],
      { cwd: join(source, "apps/desktop"), stdout: "inherit", stderr: "inherit" },
    );
    await walk.exited;
  } finally {
    await git("worktree", "remove", "--force", source);
  }
}

/** The pictures of a commit, taken now unless they are there; or a set, by its name. */
async function setOf(ref: string): Promise<PictureSet> {
  const named = allSets(SETS).find(({ name }) => name === ref);
  if (named?.changed) return named;
  const commit = await git("rev-parse", "--short=9", `${ref}^{commit}`);
  const there = allSets(SETS).find(({ name }) => name === commit);
  if (there && covers(SETS, there, WALKS, looks)) return there;
  console.log(`Taking the pictures of ${commit} first…`);
  const into = join(DIR, "taking", commit);
  rmSync(into, { recursive: true, force: true });
  await walkCommit(commit, into);
  const subject = await git("log", "-1", "--format=%s", commit);
  return keep(SETS, into, { name: commit, commit, subject, changed: false }, WALKS);
}

if (options.into) process.exit((await takePictures(options.into)) ? 0 : 1);

const before = options.against ? await setOf(options.against) : undefined;
let whole = true;
let now: PictureSet | undefined;
if (options.report) now = allSets(SETS).find(({ name }) => name !== before?.name);
else {
  const version = await thisVersion();
  const taking = join(DIR, "taking", version.name);
  rmSync(taking, { recursive: true, force: true });
  whole = await takePictures(taking);
  now = keep(SETS, taking, version, WALKS);
}
if (!now) throw new Error("No pictures yet: run it without --report");
// A set without a device and look of this one has nothing to compare.
const taken = partsOf(join(SETS, now.name));
const last = allSets(SETS).find(
  ({ name }) => name !== now.name && partsOf(join(SETS, name)).some((part) => taken.includes(part)),
);
const compared = before ?? last;
const page = await writeComparison(DIR, SETS, now, compared);
console.log(`\n${page}`);
if (notes && notesFile) {
  if (!compared) throw new Error("There is no earlier version to write notes about: name one with --against");
  const file = join(DIR, `${basename(notesFile, ".json")}.html`);
  await writeNotes(file, notes, join(SETS, compared.name), join(SETS, now.name));
  console.log(file);
}
process.exit(whole ? 0 : 1);
