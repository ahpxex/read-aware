// READAWARE: a book names its files as the disk it was made on took them.
//
// `Chapter1.xhtml` in the manifest and `chapter1.xhtml` in the archive are one
// file on macOS and Windows, and so are an accent typed as one character and
// as two, a name written with its escapes, and one with backslashes.

const fold = (name: string): string => {
  let plain = name;
  try {
    plain = decodeURIComponent(name);
  } catch {
    // A percent sign that escapes nothing belongs to the name.
  }
  return plain
    .replaceAll("\\", "/")
    .replace(/^(?:\.?\/)+/, "")
    .normalize("NFC")
    .toLowerCase();
};

/** Finds the entry a book means by a name: the one called exactly that, or the first that differs only in how it is written. */
export function entryFinder(names: readonly string[]): (name: string) => string | undefined {
  const exact = new Set(names);
  let folded: Map<string, string> | undefined;
  return (name) => {
    if (exact.has(name)) return name;
    if (!folded) {
      folded = new Map();
      for (const entry of exact) if (!folded.has(fold(entry))) folded.set(fold(entry), entry);
    }
    return folded.get(fold(name));
  };
}
