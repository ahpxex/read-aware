/** The page of `bun run shots`: every picture beside the one before, the most changed first. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { type Pixels, readPng } from "../e2e/images";
import { type Picture, PICTURES_FILE } from "../e2e/pictures";

export const SET_FILE = "set.json";

/** What a set of pictures is of. */
export interface PictureSet {
  /** Its directory: the commit, or the commit and a name for what was changed on top. */
  name: string;
  commit: string;
  subject: string;
  /** Whether files differed from the commit. */
  changed: boolean;
  /** ISO 8601. */
  taken: string;
}

/** A part of a picture that differs, in shares of its width and height. */
interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Difference {
  /** Share of the picture that differs; 1 when the two have different sizes. */
  share: number;
  boxes: Box[];
}

/**
 * How far a channel may be off before a point counts. The app's faintest line
 * on its paper is further off than this; a cover scaled anew is not.
 */
const TOLERANCE = 24;
/** Differences are gathered in squares of this many points; fewer than `ENOUGH` in one are chance. */
const TILE = 12;
const ENOUGH = 6;

/**
 * Where two pictures differ, as boxes around neighbouring differences. They are
 * compared at half their resolution, about that of the page: how an edge or a
 * scaled cover is smoothed differs from run to run in single points of the
 * screen, which nobody sees.
 */
export function difference(before: Pixels, after: Pixels): Difference {
  if (before.width !== after.width || before.height !== after.height) {
    return { share: 1, boxes: [{ left: 0, top: 0, width: 1, height: 1 }] };
  }
  const [one, other] = [halved(before), halved(after)];
  const width = after.width >> 1;
  const height = after.height >> 1;
  const columns = Math.ceil(width / TILE);
  const rows = Math.ceil(height / TILE);
  const counts = new Uint16Array(columns * rows);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 3;
      const off = Math.max(
        Math.abs(one[at] - other[at]),
        Math.abs(one[at + 1] - other[at + 1]),
        Math.abs(one[at + 2] - other[at + 2]),
      );
      if (off > TOLERANCE) counts[Math.floor(y / TILE) * columns + Math.floor(x / TILE)]++;
    }
  }
  const tiles = Uint8Array.from(counts, (count) => (count >= ENOUGH ? 1 : 0));
  const points = counts.reduce((sum, count) => (count >= ENOUGH ? sum + count : sum), 0);
  const boxes: Box[] = [];
  for (let start = 0; start < tiles.length; start++) {
    if (tiles[start] !== 1) continue;
    // Tiles that touch, or have one unchanged tile between them, are one change.
    let [left, right, top, bottom] = [columns, 0, rows, 0];
    const found = [start];
    tiles[start] = 2;
    for (let tile = found.pop(); tile !== undefined; tile = found.pop()) {
      const [column, row] = [tile % columns, Math.floor(tile / columns)];
      [left, right] = [Math.min(left, column), Math.max(right, column)];
      [top, bottom] = [Math.min(top, row), Math.max(bottom, row)];
      for (let y = Math.max(0, row - 2); y <= Math.min(rows - 1, row + 2); y++) {
        for (let x = Math.max(0, column - 2); x <= Math.min(columns - 1, column + 2); x++) {
          if (tiles[y * columns + x] !== 1) continue;
          tiles[y * columns + x] = 2;
          found.push(y * columns + x);
        }
      }
    }
    const [x, y] = [left * TILE, top * TILE];
    boxes.push({
      left: x / width,
      top: y / height,
      width: (Math.min(width, (right + 1) * TILE) - x) / width,
      height: (Math.min(height, (bottom + 1) * TILE) - y) / height,
    });
  }
  return { share: points / (width * height), boxes };
}

/** One screen on the page: a picture, the one before, or both. */
interface Pair {
  device: string;
  look: string;
  screen: string;
  before?: string;
  after?: string;
  change: "changed" | "new" | "gone" | "same";
  share: number;
  boxes: Box[];
}

function picturesOf(dir: string): Map<string, Picture> {
  const file = join(dir, PICTURES_FILE);
  const lines = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : [];
  return new Map(
    lines.map((line) => {
      const picture = JSON.parse(line) as Picture;
      return [picture.file, picture];
    }),
  );
}

/** Pairs the pictures of two sets by device, look and screen. Devices and looks only one set has are left out of the comparison. */
export function pairs(beforeDir: string | undefined, afterDir: string): Pair[] {
  const after = picturesOf(afterDir);
  const before = beforeDir ? picturesOf(beforeDir) : new Map<string, Picture>();
  const group = ({ device, look }: Picture) => `${device} ${look}`;
  const both = new Set([...before.values()].map(group));
  const now = new Set([...after.values()].map(group));
  const all: Pair[] = [];
  for (const [file, { device, look, screen }] of after) {
    const pair = { device, look, screen, after: join(afterDir, file), share: 0, boxes: [] as Box[] };
    if (!before.has(file)) {
      all.push({ ...pair, change: both.has(`${device} ${look}`) ? "new" : "same" });
      continue;
    }
    const earlier = join(beforeDir as string, file);
    const [one, other] = [readFileSync(earlier), readFileSync(pair.after)];
    const found = one.equals(other) ? { share: 0, boxes: [] } : difference(readPng(one), readPng(other));
    all.push({ ...pair, before: earlier, ...found, change: found.share > 0 ? "changed" : "same" });
  }
  for (const [file, picture] of before) {
    if (after.has(file) || !now.has(group(picture))) continue;
    const { device, look, screen } = picture;
    all.push({ device, look, screen, before: join(beforeDir as string, file), change: "gone", share: 0, boxes: [] });
  }
  return all;
}

/** The mean of every two by two points, channel after channel. */
function halved(picture: Pixels): Float32Array {
  const width = picture.width >> 1;
  const height = picture.height >> 1;
  const means = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [a, b] = [picture.at(2 * x, 2 * y), picture.at(2 * x + 1, 2 * y)];
      const [c, d] = [picture.at(2 * x, 2 * y + 1), picture.at(2 * x + 1, 2 * y + 1)];
      const at = (y * width + x) * 3;
      means[at] = (a[0] + b[0] + c[0] + d[0]) / 4;
      means[at + 1] = (a[1] + b[1] + c[1] + d[1]) / 4;
      means[at + 2] = (a[2] + b[2] + c[2] + d[2]) / 4;
    }
  }
  return means;
}

/** Writes the page and answers its path. Without an earlier set it only shows the pictures. */
export async function writeComparison(
  dir: string,
  setsDir: string,
  now: PictureSet,
  before: PictureSet | undefined,
): Promise<string> {
  const found = pairs(before && join(setsDir, before.name), join(setsDir, now.name));
  const link = (file: string | undefined) => file && relative(dir, file).split("\\").join("/");
  const data = {
    now,
    before,
    pairs: found.map((pair) => ({ ...pair, before: link(pair.before), after: link(pair.after) })),
  };
  const template = await Bun.file(join(import.meta.dir, "shots-report.html")).text();
  const file = join(dir, "index.html");
  // `<` could end the script it is written into.
  const json = JSON.stringify(data).replaceAll("<", "\\u003c");
  writeFileSync(
    file,
    template.replace("/* data */ null", () => json),
  );
  const count = (change: Pair["change"]) => found.filter((pair) => pair.change === change).length;
  console.log(
    before
      ? `${found.length} screens against ${before.name}: ${count("changed")} changed, ${count("new")} new, ${count("gone")} gone`
      : `${found.length} screens; nothing to compare them with yet`,
  );
  return file;
}
