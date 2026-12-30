/** The sets of pictures `bun run shots` has taken, each in a directory of its own, and which of them can be compared. */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Look, lookName, PICTURES_FILE } from "../e2e/pictures";
import { picturesOf, type PictureSet, SET_FILE } from "./shots-report";

/** The devices and looks a directory has pictures of, as their directories inside it. */
export const partsOf = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter((device) => device.isDirectory())
    .flatMap((device) => readdirSync(join(dir, device.name)).map((look) => join(device.name, look)));

/** The sets there are, the last taken first. */
export function allSets(root: string): PictureSet[] {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .map((name) => join(root, name, SET_FILE))
    .filter((file) => existsSync(file))
    .map((file) => JSON.parse(readFileSync(file, "utf8")) as PictureSet)
    .sort((a, b) => b.taken.localeCompare(a.taken));
}

/**
 * Whether a set has all that is to be compared: `walks` are the devices asked
 * for, each with the walk that takes them now. Pictures of the phone say nothing
 * about the desktop, and an earlier walk lacks the screens added since.
 */
export function covers(root: string, set: PictureSet, walks: Record<string, string>, looks: readonly Look[]): boolean {
  const parts = partsOf(join(root, set.name));
  return Object.entries(walks).every(
    ([device, walk]) =>
      set.walks?.[device] === walk && looks.every((look) => parts.includes(join(device, lookName(look)))),
  );
}

/**
 * Keeps a finished directory as the pictures of `version`, taken by `walks`.
 * What is there of other devices, and of other looks by the same walk, stays.
 */
export function keep(
  root: string,
  from: string,
  version: Omit<PictureSet, "taken" | "walks">,
  walks: Record<string, string>,
): PictureSet {
  const into = join(root, version.name);
  const earlier = allSets(root).find(({ name }) => name === version.name);
  const parts = partsOf(from);
  const taken = new Set(parts.map((part) => dirname(part)));
  const staying = (earlier ? partsOf(into) : []).filter((part) => {
    const device = dirname(part);
    return !parts.includes(part) && (!taken.has(device) || earlier?.walks?.[device] === walks[device]);
  });
  const pictures = [
    ...picturesOf(from).values(),
    ...[...(earlier ? picturesOf(into).values() : [])].filter(({ file }) => staying.includes(dirname(file))),
  ];
  for (const part of staying) {
    mkdirSync(dirname(join(from, part)), { recursive: true });
    renameSync(join(into, part), join(from, part));
  }
  writeFileSync(join(from, PICTURES_FILE), pictures.map((picture) => `${JSON.stringify(picture)}\n`).join(""));
  const set: PictureSet = {
    ...version,
    taken: new Date().toISOString(),
    walks: { ...earlier?.walks, ...Object.fromEntries([...taken].map((device) => [device, walks[device] as string])) },
  };
  writeFileSync(join(from, SET_FILE), `${JSON.stringify(set, null, 2)}\n`);
  mkdirSync(root, { recursive: true });
  rmSync(into, { recursive: true, force: true });
  renameSync(from, into);
  return set;
}
