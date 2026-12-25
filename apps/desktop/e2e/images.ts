/**
 * Small real images for tests that hand the app a picture: a picked
 * background, a cover a catalogue serves. Encoded here so no binary fixture
 * has to be kept in the repository. `readPng` reads a screenshot back.
 */
import { writeFileSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";

/**
 * A PNG of `width` × `height` filled with one colour. Covers must be at least
 * 120 px on their shorter side to count as covers, so callers pick real sizes.
 */
export function png(width: number, height: number, [r, g, b]: [number, number, number]): Uint8Array {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3);
  return encode(width, height, Buffer.concat(Array.from({ length: height }, () => row)));
}

/** A PNG file of 8-bit RGB rows, each after its filter byte. */
function encode(width: number, height: number, pixels: Buffer): Uint8Array {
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

/**
 * A PNG of `width` × `height` with a pattern of its own per `seed`, so that no
 * two are alike: as costly to decode and to show as a photograph of that size,
 * yet quick to write and small on disk.
 */
export function patternPng(width: number, height: number, seed: number): Uint8Array {
  const stride = 1 + width * 3;
  // One long row, read from another place for every line.
  const source = Buffer.alloc(stride + 4_096);
  for (let at = 0; at < source.length; at++) source[at] = (at * (3 + (seed % 7)) + seed * 31) % 251;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    source.copy(pixels, y * stride + 1, (y * 5 + seed) % 4_096, ((y * 5 + seed) % 4_096) + stride - 1);
  }
  return encode(width, height, pixels);
}

/** Writes `png(...)` to `path` and returns the path. */
export function writePng(path: string, width: number, height: number, colour: [number, number, number]): string {
  writeFileSync(path, png(width, height, colour));
  return path;
}

export interface Pixels {
  width: number;
  height: number;
  /** The colour at a point, each channel 0–255. */
  at(x: number, y: number): [number, number, number];
}

/** Reads a device's screenshot: PNG with 8-bit RGB or RGBA pixels, not interlaced. */
export function readPng(bytes: Uint8Array): Pixels {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = file.readUInt32BE(16);
  const height = file.readUInt32BE(20);
  const [depth, colour, , , interlace] = file.subarray(24, 29);
  if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) {
    throw new Error(`Unexpected PNG: depth ${depth}, colour type ${colour}, interlace ${interlace}`);
  }
  const data: Buffer[] = [];
  for (let at = 8; at < file.length; ) {
    const length = file.readUInt32BE(at);
    if (file.toString("latin1", at + 4, at + 8) === "IDAT") data.push(file.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(data));
  const size = colour === 6 ? 4 : 3;
  const stride = width * size;
  const pixels = Buffer.alloc(stride * height);
  // Each row is stored as differences from its neighbours (PNG, section 9).
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const left = x >= size ? pixels[y * stride + x - size] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const corner = x >= size && y > 0 ? pixels[(y - 1) * stride + x - size] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - corner;
        const [a, b, c] = [Math.abs(estimate - left), Math.abs(estimate - up), Math.abs(estimate - corner)];
        predicted = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      pixels[y * stride + x] = raw[y * (stride + 1) + 1 + x] + predicted;
    }
  }
  return {
    width,
    height,
    at(x, y) {
      const start = y * stride + x * size;
      return [pixels[start], pixels[start + 1], pixels[start + 2]];
    },
  };
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(Bun.hash.crc32(body));
  return Buffer.concat([length, body, crc]);
}
