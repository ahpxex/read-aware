/**
 * The part of a Markdown file ReadAware keeps up to date: the lines between
 * two HTML comments, which a rendered note does not show. What stands outside
 * them is the reader's, and is written back exactly as it was read.
 *
 * The closing comment says what the part holds: whose notes, as of which
 * revision, and a fingerprint of the text, by which a later update sees that
 * someone wrote inside and leaves the file alone.
 */
export type RegionMeta = {
  /** The book's ID in ReadAware, the same on each of the reader's devices. */
  book: string;
  /** The revision of the notes it was written from. */
  notes: string;
  /** Whether the notes stand under the book's chapters. */
  chapters: boolean;
};

export type Region = {
  before: string;
  after: string;
  meta: RegionMeta;
  /** Nobody wrote between the comments since. */
  intact: boolean;
};

const BEGIN = /^[ \t]*<!-- readaware:begin\b.*-->[ \t]*$/;
const END = /^[ \t]*<!-- readaware:end\b(.*)-->[ \t]*$/;

/** Not a secret: it tells an edited text from the one that was written (FNV-1a, two 32-bit halves). */
function fingerprint(text: string): string {
  let low = 0x811c9dc5;
  let high = 0x9747b28c;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    low = Math.imul(low ^ unit, 0x01000193);
    high = Math.imul(high ^ (unit + index), 0x01000193);
  }
  return [high, low].map((half) => (half >>> 0).toString(16).padStart(8, "0")).join("");
}

/** The text as it reads: editors and sync services change line ends and trailing space on their own. */
const settled = (lines: readonly string[]) =>
  lines
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();

function metaOf(attributes: string): (RegionMeta & { text: string }) | null {
  const values = new Map([...attributes.matchAll(/([a-z]+)="([^"]*)"/g)].map((match) => [match[1], match[2]!]));
  const [book, notes, text] = [values.get("book"), values.get("notes"), values.get("text")];
  if (!book || !notes || !text) return null;
  try {
    return { book: decodeURIComponent(book), notes, text, chapters: values.get("chapters") === "yes" };
  } catch {
    // Not an ID this plugin wrote: the comment is no longer ours.
    return null;
  }
}

/** The kept part of a file, `null` when it has none. */
export function readRegion(file: string): Region | null {
  // Each line with its own end, so the parts around the region stay byte for byte.
  const lines = file.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const bare = lines.map((line) => line.replace(/\r?\n$/, "").replace(/^\uFEFF/, ""));
  const begin = bare.findIndex((line) => BEGIN.test(line));
  if (begin < 0) return null;
  const end = bare.findIndex((line, index) => index > begin && END.test(line));
  if (end < 0) return null;
  const meta = metaOf(END.exec(bare[end]!)![1]!);
  if (!meta) return null;
  const { text, ...rest } = meta;
  const mark = lines[begin]!.startsWith("\uFEFF") ? "\uFEFF" : "";
  return {
    before: mark + lines.slice(0, begin).join(""),
    after: lines.slice(end + 1).join(""),
    meta: rest,
    intact: fingerprint(settled(bare.slice(begin + 1, end))) === text,
  };
}

/** `around` is the file as it was read, or `null` for a new one. `hint` tells whoever opens the source. */
export function writeRegion(
  around: Pick<Region, "before" | "after"> | null,
  notes: string,
  meta: RegionMeta,
  hint: string,
): string {
  // A note may quote these very comments; written as text, it cannot end the part early.
  const lines = notes
    .replace(/<!-- readaware:/g, "&lt;!-- readaware:")
    .trim()
    .split(/\r?\n/);
  const attributes = [
    `book="${encodeURIComponent(meta.book)}"`,
    `notes="${meta.notes}"`,
    ...(meta.chapters ? ['chapters="yes"'] : []),
    `text="${fingerprint(settled(lines))}"`,
  ];
  const region = [
    `<!-- readaware:begin ${hint.replace(/--/g, "")} -->`,
    "",
    ...lines,
    "",
    `<!-- readaware:end ${attributes.join(" ")} -->`,
    "",
  ];
  const { before, after } = around ?? { before: "", after: "" };
  const newline = `${before}${after}`.includes("\r\n") ? "\r\n" : "\n";
  return before + region.join(newline) + after;
}
