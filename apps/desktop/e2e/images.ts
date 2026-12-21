/**
 * Small real images for tests that hand the app a picture: a picked
 * background, a cover a catalogue serves. Encoded here so no binary fixture
 * has to be kept in the repository.
 */
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

/**
 * A PNG of `width` × `height` filled with one colour. Covers must be at least
 * 120 px on their shorter side to count as covers, so callers pick real sizes.
 */
export function png(width: number, height: number, [r, g, b]: [number, number, number]): Uint8Array {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB, no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Writes `png(...)` to `path` and returns the path. */
export function writePng(path: string, width: number, height: number, colour: [number, number, number]): string {
  writeFileSync(path, png(width, height, colour));
  return path;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(Bun.hash.crc32(body));
  return Buffer.concat([length, body, crc]);
}
