import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Pixels, png } from "../e2e/images";
import { parseLooks, type Picture, PICTURES_FILE } from "../e2e/pictures";
import { notedPictures, partToShow, writeNotes } from "./shots-notes";
import { difference, pairs, picturesOf } from "./shots-report";
import { covers, keep } from "./shots-sets";

const dir = mkdtempSync(join(tmpdir(), "readaware-shots-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A white picture with black rectangles: [left, top, width, height]. */
function drawn(width: number, height: number, ...marks: [number, number, number, number][]): Pixels {
  return {
    width,
    height,
    at: (x, y) =>
      marks.some(([left, top, w, h]) => x >= left && x < left + w && y >= top && y < top + h)
        ? [0, 0, 0]
        : [255, 255, 255],
  };
}

test("two pictures that look alike do not differ, down to how text is smoothed", () => {
  const nearly: Pixels = { ...drawn(100, 100), at: () => [235, 235, 235] };
  expect(difference(drawn(100, 100), nearly)).toEqual({ share: 0, boxes: [] });
});

test("the faintest line of the app is a change, an edge smoothed otherwise is not", () => {
  const paper: Pixels = { ...drawn(200, 200), at: () => [245, 245, 243] };
  const line: Pixels = { ...paper, at: (_, y) => (y === 100 || y === 101 ? [220, 216, 210] : [245, 245, 243]) };
  expect(difference(paper, line).boxes).toHaveLength(1);
  const edge = (smoothed: number): Pixels => ({
    ...paper,
    at: (x) => (x < 100 ? [0, 0, 0] : x === 100 ? [smoothed, smoothed, smoothed] : [255, 255, 255]),
  });
  expect(difference(edge(100), edge(140)).share).toBe(0);
});

test("changes near each other are one box, others have their own", () => {
  const marks: [number, number, number, number][] = [
    [0, 0, 10, 10],
    [30, 0, 10, 10],
    [400, 200, 10, 10],
  ];
  const { share, boxes } = difference(drawn(480, 240), drawn(480, 240, ...marks));
  expect(share).toBeCloseTo(300 / (480 * 240));
  expect(boxes).toHaveLength(2);
  expect(boxes[0]).toMatchObject({ left: 0, top: 0, width: 48 / 480, height: 24 / 240 });
});

test("a picture of another size is all changed", () => {
  expect(difference(drawn(100, 100), drawn(100, 120)).share).toBe(1);
});

/** A set with a white screen, or a black one, per picture. */
function set(name: string, pictures: Record<string, "white" | "black">): string {
  const root = join(dir, name);
  const lines = Object.entries(pictures).map(([path, colour]) => {
    const [device, look, screen] = path.split("/") as [string, string, string];
    const picture: Picture = { device, look, screen, file: `${path}.png` };
    mkdirSync(dirname(join(root, picture.file)), { recursive: true });
    writeFileSync(join(root, picture.file), png(40, 40, colour === "white" ? [255, 255, 255] : [0, 0, 0]));
    return JSON.stringify(picture);
  });
  writeFileSync(join(root, PICTURES_FILE), `${lines.join("\n")}\n`);
  return root;
}

test("screens are paired across sets, and a device only one set has is not missing from the other", () => {
  const before = set("before", {
    "desktop/en-light/shelf": "white",
    "desktop/en-light/notes": "white",
    "desktop/en-light/old": "white",
    "ios/en-light/shelf": "white",
  });
  const after = set("after", {
    "desktop/en-light/shelf": "white",
    "desktop/en-light/notes": "black",
    "desktop/en-light/new": "white",
    "android/en-light/shelf": "white",
  });
  expect(pairs(before, after).map(({ device, screen, change }) => [device, screen, change])).toEqual([
    ["desktop", "shelf", "same"],
    ["desktop", "notes", "changed"],
    ["desktop", "new", "new"],
    ["android", "shelf", "same"],
    ["desktop", "old", "gone"],
  ]);
});

test("looks are languages the tests speak, light unless said", () => {
  expect(parseLooks("en,zh-Hans-dark")).toEqual([
    { language: "en", theme: "light" },
    { language: "zh-Hans", theme: "dark" },
  ]);
  expect(() => parseLooks("xx-dark")).toThrow('No look "xx-dark"');
});

const VERSION = { name: "abc", commit: "abc", subject: "a change", changed: false };
const EN = parseLooks("en");

test("a version has the pictures to compare only of the devices, looks and walk they were taken by", () => {
  const root = join(dir, "sets");
  const kept = keep(root, set("phone", { "ios/en-light/shelf": "white" }), VERSION, { ios: "walk 1" });
  expect(covers(root, kept, { ios: "walk 1" }, EN)).toBe(true);
  expect(covers(root, kept, { desktop: "walk 1" }, EN)).toBe(false);
  expect(covers(root, kept, { ios: "walk 1" }, parseLooks("en,de"))).toBe(false);
  expect(covers(root, kept, { ios: "walk 2" }, EN)).toBe(false);
});

test("pictures taken later of the same version join those there, and replace those of an earlier walk", () => {
  const root = join(dir, "joined");
  const add = (name: string, pictures: Record<string, "white" | "black">, walks: Record<string, string>) =>
    keep(root, set(name, pictures), VERSION, walks);
  const files = () => [...picturesOf(join(root, "abc")).keys()].sort();
  add("first", { "ios/en-light/shelf": "white" }, { ios: "1" });
  add("second", { "desktop/en-light/shelf": "white" }, { desktop: "1" });
  const kept = add("third", { "desktop/de-light/shelf": "white" }, { desktop: "1" });
  expect(files()).toEqual(["desktop/de-light/shelf.png", "desktop/en-light/shelf.png", "ios/en-light/shelf.png"]);
  expect(covers(root, kept, { desktop: "1", ios: "1" }, EN)).toBe(true);
  add("fourth", { "desktop/en-light/shelf": "black" }, { desktop: "2" });
  expect(files()).toEqual(["desktop/en-light/shelf.png", "ios/en-light/shelf.png"]);
});

test("notes show the screens they name, also one that has another name now", async () => {
  const before = set("noted before", { "desktop/en-light/old": "white", "desktop/en-light/shelf": "white" });
  const after = set("noted after", { "desktop/en-light/new": "black", "desktop/en-light/shelf": "black" });
  const notes = (...screens: (string | { before?: string; after?: string })[]) => ({
    title: "What changed",
    sections: [{ title: "A <page>", asked: "make it black", notes: ["it is"], screens }],
  });
  const [section] = notedPictures(notes("shelf", { before: "old", after: "new" }), before, after);
  expect(section?.pairs.map((pair) => [pair.before?.screen, pair.after?.screen])).toEqual([
    ["shelf", "shelf"],
    ["old", "new"],
  ]);
  expect(() => notedPictures(notes("shelve"), before, after)).toThrow('No picture of "shelve"');
  expect(() => notedPictures(notes({ before: "old", after: "old" }), before, after)).toThrow("No picture of");

  const page = join(dir, "page.html");
  await writeNotes(page, notes("shelf"), before, after);
  const html = readFileSync(page, "utf8");
  expect(html).toContain("<h2>A &lt;page&gt;</h2>");
  expect(html.match(/src="data:image\/png;base64,/g)).toHaveLength(2);
  expect(html).not.toContain("<!-- ");
});

test("a dialog is shown by itself, as large as both its sizes need", () => {
  const front = { left: 0.2, top: 0.1, width: 0.6, height: 0.8 };
  const part = partToShow([{ front }, { front: { ...front, left: 0.3, width: 0.65 } }]);
  expect(part.left).toBeCloseTo(0.2);
  expect(part.left + part.width).toBeCloseTo(0.95);
  expect(partToShow([{ front }, {}])).toEqual({ left: 0, top: 0, width: 1, height: 1 });
});
