// READAWARE: a percent sign that escapes nothing belongs to the name.
//
// A chapter in `100%.xhtml`, or an address that was already decoded once, is
// no URI, and `decodeURI` throws on it. Books have both. The native side reads
// its names the same way (`percent_decode_str` in crates/store).

const BARE_PERCENT = /%(?![0-9a-f]{2})/gi;

const lenient = (decode: (value: string) => string) => (value: string) => {
  if (!value.includes("%")) return value;
  try {
    return decode(value.replace(BARE_PERCENT, "%25"));
  } catch {
    // Its escapes are of no UTF-8: they stand as they are written.
    return value;
  }
};

/** `decodeURI` for an address out of a book: what escapes nothing stays. */
export const decodeAddress = lenient(decodeURI);
/** `decodeURIComponent` for a name out of a book: what escapes nothing stays. */
export const decodeName = lenient(decodeURIComponent);
