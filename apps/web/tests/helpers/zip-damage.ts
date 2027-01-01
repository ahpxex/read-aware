import { strToU8 } from "fflate";

/** Overwrite part of a stored entry, so that it no longer adds up to its checksum. */
export function damageEntry(zip: Uint8Array, path: string): void {
  const name = strToU8(path);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  for (let at = 0; at + 30 + name.length < zip.length; at++) {
    if (view.getUint32(at, true) !== 0x04034b50 || view.getUint16(at + 26, true) !== name.length) continue;
    if (!name.every((byte, index) => zip[at + 30 + index] === byte)) continue;
    const data = at + 30 + name.length + view.getUint16(at + 28, true);
    const size = view.getUint32(at + 18, true);
    zip.fill(0xff, data + Math.min(40, size >> 1), data + Math.min(80, size));
    return;
  }
  throw new Error(`No entry ${path} to damage`);
}

/** The ZIP as far as its directory, which stands at its end. */
export const withoutDirectory = (zip: Uint8Array): Uint8Array =>
  zip.slice(0, new DataView(zip.buffer, zip.byteOffset).getUint32(zip.length - 6, true));
