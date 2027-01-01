import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import fc from "fast-check";
import { strToU8, unzipSync, Zip, ZipDeflate, ZipPassThrough, zipSync } from "fflate";
import { rebuildZipDirectory } from "@foliate/zip-directory";
import { withoutDirectory } from "./helpers/zip-damage";

const CASES = join(import.meta.dir, "../../../crates/store/src/import_cases/zip_directory_cases.json");

const ENTRY = [0x50, 0x4b, 3, 4];
const mtime = new Date(2027, 0, 1);
const zipped = (files: Parameters<typeof zipSync>[0], level: 0 | 6 = 6) => zipSync(files, { level, mtime });

/** A ZIP written as a stream, its sizes after each entry. */
function streamed(files: Record<string, Uint8Array>, stored: readonly string[] = []): Uint8Array {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
  });
  for (const [name, bytes] of Object.entries(files)) {
    const entry = stored.includes(name) ? new ZipPassThrough(name) : new ZipDeflate(name);
    entry.mtime = mtime;
    zip.add(entry);
    entry.push(bytes, true);
  }
  zip.end();
  return new Uint8Array(Buffer.concat(chunks));
}

const mended = (bytes: Uint8Array) => {
  const directory = rebuildZipDirectory(bytes);
  return directory && new Uint8Array(Buffer.concat([bytes, directory]));
};

const FILES = {
  mimetype: strToU8("application/epub+zip"),
  "OPS/一.xhtml": strToU8("text ".repeat(40)),
  "b/": strToU8(""),
};
const inner = zipped({ "in.txt": strToU8("inside"), "too.txt": strToU8("inside too") }, 0);
const wrongSize = (size: number) => {
  const bytes = withoutDirectory(zipped(FILES));
  new DataView(bytes.buffer).setUint32(18, size, true);
  return bytes;
};
const SAMPLES: Record<string, Uint8Array> = {
  "the directory is gone": withoutDirectory(zipped(FILES)),
  "cut in the last entry": withoutDirectory(zipped({ ...FILES, last: strToU8("the last of them") })).slice(0, -9),
  "cut in the head of the last entry": withoutDirectory(zipped({ ...FILES, last: strToU8("") })).slice(0, -3),
  "cut in the directory": zipped(FILES).slice(0, -60),
  "sizes after the entries": withoutDirectory(streamed(FILES)),
  "sizes after the entries, and cut": withoutDirectory(streamed(FILES)).slice(0, -20),
  "a ZIP stored in it": withoutDirectory(zipped({ "in.zip": [inner, { level: 0 }], ...FILES })),
  "a ZIP stored in it, its size after it": withoutDirectory(streamed({ "in.zip": inner, ...FILES }, ["in.zip"])),
  "a size too small to be true": wrongSize(0),
  "a size past the end": wrongSize(0x7fffffff),
  "something before the first entry": new Uint8Array(
    Buffer.concat([strToU8("PK junk"), withoutDirectory(zipped(FILES))]),
  ),
  "no entry": strToU8("PK\x03\x04 and nothing more than that, for the length of an entry"),
  empty: new Uint8Array(),
};

describe("a ZIP without its directory", () => {
  test("has every entry that is whole", () => {
    for (const [name, sample] of Object.entries(SAMPLES)) {
      if (["no entry", "empty"].includes(name)) continue;
      const bytes = mended(sample)!;
      for (const [path, content] of Object.entries(FILES)) {
        if (name === "sizes after the entries, and cut" && path !== "mimetype") continue;
        expect([name, path, unzipSync(bytes, { filter: (file) => file.name === path })[path]]).toEqual([
          name,
          path,
          content,
        ]);
      }
    }
    const nested = unzipSync(mended(SAMPLES["a ZIP stored in it, its size after it"]!)!);
    expect(Object.keys(nested)).toEqual(["in.zip", ...Object.keys(FILES)]);
    expect(nested["in.zip"]).toEqual(inner);
  });

  test("any files come back from any way of writing them, and any cut keeps the entries before it", () => {
    const file = fc.record({ bytes: fc.uint8Array({ maxLength: 300 }), stored: fc.boolean() });
    fc.assert(
      fc.property(
        fc.dictionary(fc.string({ unit: "grapheme", minLength: 1, maxLength: 12 }), file, {
          minKeys: 1,
          maxKeys: 6,
          noNullPrototype: true,
        }),
        fc.boolean(),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (files, stream, share) => {
          const names = Object.keys(files);
          const contents = Object.fromEntries(names.map((name) => [name, files[name]!.bytes]));
          const whole = withoutDirectory(
            stream
              ? streamed(
                  contents,
                  names.filter((name) => files[name]!.stored),
                )
              : zipSync(
                  Object.fromEntries(
                    names.map((name) => [name, [files[name]!.bytes, { level: files[name]!.stored ? 0 : 6 }]]),
                  ),
                ),
          );
          expect(unzipSync(mended(whole)!)).toEqual(contents);
          const cut = whole.slice(0, Math.floor(whole.length * share));
          const bytes = mended(cut);
          const kept = bytes ? entryNames(bytes) : [];
          // Only the last may be in part.
          for (const name of kept.slice(0, -1))
            expect(unzipSync(bytes!, { filter: (entry) => entry.name === name })[name]).toEqual(contents[name]!);
          expect(names.filter((name) => kept.includes(name))).toEqual(names.slice(0, kept.length));
        },
      ),
      { numRuns: 300 },
    );
  });

  test("anything at all takes time by its length", () => {
    // Entries that say their sizes follow, and none do.
    const entry = new Uint8Array(31);
    entry.set([...ENTRY, 20, 0, 8]);
    entry[26] = 1;
    const many = new Uint8Array(Buffer.concat(Array.from({ length: 60_000 }, () => entry)));
    const begun = performance.now();
    expect(rebuildZipDirectory(many)).not.toBeNull();
    expect(performance.now() - begun).toBeLessThan(2_000);
    fc.assert(
      fc.property(fc.array(fc.oneof(fc.constant(new Uint8Array(ENTRY)), fc.uint8Array({ maxLength: 40 }))), (parts) => {
        rebuildZipDirectory(new Uint8Array(Buffer.concat(parts)));
      }),
    );
  });

  // The app's own reader makes the same directory; write the file with READAWARE_WRITE_ZIP_CASES=1.
  test("the cases shared with the native side are these", async () => {
    const cases = Object.entries(SAMPLES).map(([name, bytes]) => {
      const directory = rebuildZipDirectory(bytes);
      return {
        name,
        file: Buffer.from(bytes).toString("base64"),
        directory: directory && Buffer.from(directory).toString("base64"),
      };
    });
    if (process.env.READAWARE_WRITE_ZIP_CASES) await Bun.write(CASES, `${JSON.stringify(cases, null, 2)}\n`);
    expect(await Bun.file(CASES).json()).toEqual(cases);
  });
});

const entryNames = (bytes: Uint8Array): string[] => {
  const names: string[] = [];
  unzipSync(bytes, {
    filter: ({ name }) => {
      names.push(name);
      return false;
    },
  });
  return names;
};
