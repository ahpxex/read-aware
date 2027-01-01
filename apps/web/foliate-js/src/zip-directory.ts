/**
 * READAWARE: the directory of a ZIP that lost it. A ZIP lists its entries at
 * its end, so a download that broke off has every entry but the last and no
 * list of them, and nothing opens it. Each entry also says what it is where it
 * lies; from that the list is made again.
 *
 * Mirrored by `zip_file.rs` in `crates/store`, which opens the books the app
 * reads where they are stored; `zip_directory_cases.json` holds both to the
 * same bytes.
 */
const ENTRY = 0x04034b50;
const LISTED = 0x02014b50;
const END = 0x06054b50;
const DESCRIPTOR = 0x08074b50;
const ENTRY_BYTES = 30;
/** The entry's sizes and checksum follow its data. */
const SIZES_FOLLOW = 0x8;
/** The size is in the extra field, as eight bytes. */
const LONG = 0xffffffff;

type Found = { at: number; name: Uint8Array; size: number; fullSize: number; checksum: number };

/** The records to put after `bytes` so that they are a whole ZIP; null when there is no entry in them. */
export function rebuildZipDirectory(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found = entriesOf(bytes, view);
  if (!found.length) return null;
  const records = new Uint8Array(found.reduce((sum, { name }) => sum + 46 + name.length, 22));
  const out = new DataView(records.buffer);
  let at = 0;
  for (const entry of found) {
    out.setUint32(at, LISTED, true);
    out.setUint16(at + 4, 20, true);
    // Version needed, flags, method, time and date, as they stand before the entry.
    records.set(bytes.subarray(entry.at + 4, entry.at + 14), at + 6);
    out.setUint32(at + 16, entry.checksum, true);
    out.setUint32(at + 20, entry.size, true);
    out.setUint32(at + 24, entry.fullSize, true);
    out.setUint16(at + 28, entry.name.length, true);
    out.setUint32(at + 42, entry.at, true);
    records.set(entry.name, at + 46);
    at += 46 + entry.name.length;
  }
  out.setUint32(at, END, true);
  out.setUint16(at + 8, found.length, true);
  out.setUint16(at + 10, found.length, true);
  out.setUint32(at + 12, at, true);
  out.setUint32(at + 16, bytes.length, true);
  return records;
}

function entriesOf(bytes: Uint8Array, view: DataView): Found[] {
  const found: Found[] = [];
  // One entry whose end cannot be told from its sizes is enough to stop asking:
  // looking for the end of each of them through the whole file would never be done.
  let sizesTell = true;
  let at = nextRecord(view, 0);
  while (at !== null && found.length < 0xffff && view.getUint32(at, true) === ENTRY) {
    const nameEnd = at + ENTRY_BYTES + view.getUint16(at + 26, true);
    const start = nameEnd + view.getUint16(at + 28, true);
    if (start > bytes.length) break;
    const name = bytes.subarray(at + ENTRY_BYTES, nameEnd);
    let checksum = view.getUint32(at + 14, true);
    let size = view.getUint32(at + 18, true);
    let fullSize = view.getUint32(at + 22, true);
    if (size === LONG || fullSize === LONG) [fullSize, size] = longSizes(view, nameEnd, start) ?? [fullSize, size];
    if (size === 0 && view.getUint16(at + 6, true) & SIZES_FOLLOW) {
      const first = nextRecord(view, start) ?? bytes.length;
      let told = descriptorBefore(view, start, first);
      for (let end = first; sizesTell && !told && end < bytes.length; told = descriptorBefore(view, start, end))
        end = nextRecord(view, end + 4) ?? bytes.length;
      if (!told && first < bytes.length) sizesTell = false;
      ({ size, fullSize, checksum } = told ?? { size: first - start, fullSize: 0, checksum: 0 });
    } else if (!isRecord(view, start + size)) {
      // A size that leads to no other record is believed only as far as the next one.
      const room = (nextRecord(view, start) ?? bytes.length) - start;
      if (size === 0 || size > room) size = room;
    }
    found.push({ at, name, size, fullSize, checksum });
    at = nextRecord(view, start + size);
  }
  return found;
}

/** Whether an entry, the directory or the sizes after an entry begin here. */
function isRecord(view: DataView, at: number): boolean {
  if (at === view.byteLength) return true;
  if (at + 4 > view.byteLength) return false;
  return [ENTRY, LISTED, END, DESCRIPTOR].includes(view.getUint32(at, true));
}

/** Where the next entry begins, or the directory; null when neither does. */
function nextRecord(view: DataView, from: number): number | null {
  for (let at = from; at + ENTRY_BYTES <= view.byteLength; at++) {
    if (view.getUint8(at) !== 0x50) continue;
    const signature = view.getUint32(at, true);
    if (signature === ENTRY || signature === LISTED) return at;
  }
  return null;
}

/** What the record between an entry's data and `end` says, when it fits the data that lies before it. */
function descriptorBefore(view: DataView, start: number, end: number) {
  for (const [length, signed] of [
    [16, true],
    [24, true],
    [12, false],
    [20, false],
  ] as const) {
    const at = end - length;
    if (at < start || (signed && view.getUint32(at, true) !== DESCRIPTOR)) continue;
    const checksum = at + (signed ? 4 : 0);
    const long = length >= 20;
    const size = long ? long64(view, checksum + 4) : view.getUint32(checksum + 4, true);
    if (size !== at - start) continue;
    const fullSize = long ? long64(view, checksum + 12) : view.getUint32(checksum + 8, true);
    return { size, fullSize: Math.min(fullSize, LONG - 1), checksum: view.getUint32(checksum, true) };
  }
  return null;
}

/** Whole and packed size from a ZIP64 extra field. */
function longSizes(view: DataView, from: number, to: number): [number, number] | null {
  for (let at = from; at + 4 <= to; at += 4 + view.getUint16(at + 2, true))
    if (view.getUint16(at, true) === 1 && at + 20 <= to)
      return [Math.min(long64(view, at + 4), LONG - 1), Math.min(long64(view, at + 12), LONG - 1)];
  return null;
}

const long64 = (view: DataView, at: number) => view.getUint32(at, true) + view.getUint32(at + 4, true) * 2 ** 32;
