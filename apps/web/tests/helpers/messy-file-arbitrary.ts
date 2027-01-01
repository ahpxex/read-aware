/** Random files of every format (see messy-format.ts): a few faults at once, and bytes that are no longer what they were. */
import fc from "fast-check";
import { FORMAT_NAMES, formatOf, type FormatName } from "./messy-formats";
import type { MessyFile } from "./messy-format";
import { WORDS, type PlainText, type Script } from "./messy-text";

/** What happened to the finished file; places are shares of its length, so that they mean something in any file. */
export type Damage =
  | { kind: "cut"; at: number }
  | { kind: "changed"; bytes: ReadonlyArray<{ at: number; to: number }> }
  | { kind: "zeroed" | "dropped" | "twice"; at: number; length: number };

export type MessyFileReading = {
  format: FormatName;
  text: PlainText;
  faults: string[];
  damage: Damage | null;
  mode: "paginated-single" | "paginated-double" | "scroll";
  width: number;
  height: number;
};

const place = fc.double({ min: 0, max: 1, noNaN: true });
const damage: fc.Arbitrary<Damage> = fc.oneof(
  fc.record({ kind: fc.constant("cut" as const), at: place }),
  fc.record({
    kind: fc.constant("changed" as const),
    bytes: fc.array(fc.record({ at: place, to: fc.nat(255) }), { minLength: 1, maxLength: 12 }),
  }),
  fc.record({
    kind: fc.constantFrom("zeroed" as const, "dropped" as const, "twice" as const),
    at: place,
    length: fc.integer({ min: 1, max: 600 }),
  }),
);

const text: fc.Arbitrary<PlainText> = fc.record({
  chapters: fc.integer({ min: 3, max: 5 }),
  paragraphs: fc.integer({ min: 2, max: 7 }),
  // Long enough for the words a chapter opens with (`openingOf`).
  length: fc.integer({ min: 20, max: 500 }),
  script: fc.constantFrom(...(Object.keys(WORDS) as Script[])),
});

export const messyFileReading: fc.Arbitrary<MessyFileReading> = fc.constantFrom(...FORMAT_NAMES).chain((format) =>
  fc.record({
    format: fc.constant(format),
    text,
    faults: fc.uniqueArray(fc.constantFrom(...Object.keys(formatOf(format).faults)), { maxLength: 3 }),
    damage: fc.option(damage, { freq: 1 }),
    mode: fc.constantFrom("paginated-single", "paginated-double", "scroll"),
    width: fc.constantFrom(390, 820, 1280),
    height: fc.constantFrom(560, 844),
  }),
);

export function damaged(bytes: Uint8Array, harm: Damage): Uint8Array {
  const at = (share: number) => Math.min(Math.floor(share * bytes.length), Math.max(0, bytes.length - 1));
  if (harm.kind === "cut") return bytes.slice(0, at(harm.at));
  if (harm.kind === "changed") {
    const changed = bytes.slice();
    if (bytes.length) for (const { at: share, to } of harm.bytes) changed[at(share)] = to;
    return changed;
  }
  const from = at(harm.at);
  const to = Math.min(bytes.length, from + harm.length);
  if (harm.kind === "zeroed") return bytes.slice().fill(0, from, to);
  const rest = harm.kind === "dropped" ? to : from;
  const whole = new Uint8Array((harm.kind === "dropped" ? from : to) + bytes.length - rest);
  whole.set(bytes.subarray(0, harm.kind === "dropped" ? from : to));
  whole.set(bytes.subarray(rest), harm.kind === "dropped" ? from : to);
  return whole;
}

/** The file to read. Where its bytes were damaged nothing is promised of its text, and it may not open. */
export async function messyFileOf({ format, text, faults, damage }: MessyFileReading): Promise<MessyFile> {
  const file = await formatOf(format).make(text, faults);
  return damage ? { ...file, bytes: damaged(file.bytes, damage), words: [], hopeless: "maybe" } : file;
}

/** In words, for a failure's report. */
export const describeMessyFile = ({ format, text, faults, damage }: MessyFileReading): string =>
  [
    `${format}, ${text.chapters} chapters of ${text.paragraphs} paragraphs (${text.script}, ${text.length})`,
    ...faults.map((fault) => formatOf(format).faults[fault]!),
    ...(damage ? [`its bytes: ${JSON.stringify(damage)}`] : []),
  ].join("\n");
