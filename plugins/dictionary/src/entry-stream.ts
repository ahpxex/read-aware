/**
 * The streamed entry format and its parser.
 *
 * A lookup streams its entry as tagged plain-text lines, the gist first (what
 * the term means in the passage, in a sentence or two), so the reader has an
 * answer within a second or two while the senses are still being written. JSON could not do this: a partial object is not
 * readable, and the model cannot be relied on to order its keys.
 *
 * The parser is a pure function of the text received so far, so the result
 * never depends on how the reply was split into deltas. It forgives the usual
 * drift from the format (Markdown bullets or bold around tags, numbered tags
 * like `SENSE 1:`, a fullwidth colon, code fences, CRLF, a field wrapped onto
 * a second line). The line still being written is read only once its tag is
 * complete, and an untagged partial line is held back, so text never flickers
 * into the wrong field.
 */
import type { PluginDictionaryEntry } from "@read-aware/plugin-types";

/** The reply format, appended to the lexicographer's system prompt. */
export function entryFormatInstruction(languageName: string): string {
  return [
    "Reply in this plain-text line format and nothing else: no JSON, no Markdown, no code fences.",
    "Each line starts with its tag in capitals and a colon. Write the lines in this order:",
    `GIST: one or two plain sentences in ${languageName} telling the reader what the term means. When a passage is given, say what it means there: its basic meaning joined with how this passage uses it, enough to keep reading without the rest of the entry`,
    "HEADWORD: the term in its dictionary form, in its original language",
    "PRONUNCIATION: IPA; leave this line out when unsure",
    `SENSE: part of speech, its full name in ${languageName} | a detailed, precise definition in ${languageName}`,
    `EXAMPLE: a natural example sentence for the sense above, in ${languageName}`,
    "Repeat SENSE with one or two EXAMPLE lines for each common sense.",
    `ETYMOLOGY: the origin and roots of the word itself, in ${languageName}; leave this line out when genuinely unknown`,
    "Keep each field on one line.",
  ].join("\n");
}

type Tag = "gist" | "headword" | "pronunciation" | "context" | "sense" | "example" | "etymology";

const TAG_LINE =
  /^\s*(?:[-*•]\s+|\d+[.)]\s+|#+\s*)?(?:\*\*|__)?\s*(GIST|HEADWORD|PRONUNCIATION|CONTEXT|SENSE|EXAMPLE|ETYMOLOGY)(?:\s*\d+)?\s*(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?\s*(.*)$/i;
const FENCE = /^\s*```/;
const MAX_SENSES = 60;
const MAX_EXAMPLES = 30;

/** What the parser can read so far; `headword` falls back to the looked-up term. */
export function parseStreamedEntry(text: string, term: string): PluginDictionaryEntry {
  const entry: PluginDictionaryEntry = { headword: term, senses: [] };
  let headword = "";
  // The field an untagged line continues.
  let last: { tag: Tag; sense?: number; example?: number } | null = null;
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, index) => {
    const partial = index === lines.length - 1;
    if (FENCE.test(raw)) return;
    const match = TAG_LINE.exec(raw);
    if (!match) {
      const extra = raw.trim();
      // A partial untagged line may still become a tag: wait for its newline.
      if (!extra || partial || !last) return;
      append(entry, last, extra);
      if (last.tag === "headword") headword = `${headword} ${extra}`.trim();
      return;
    }
    const tag = match[1]!.toLowerCase() as Tag;
    const value = unwrap(match[2]!);
    if (tag === "sense") {
      const divider = value.search(/[|｜]/);
      // Until its divider arrives, a partial line may be a bare part of speech.
      if (divider < 0 && partial) return;
      entry.senses.push(
        divider < 0
          ? { partOfSpeech: "", definition: value, examples: [] }
          : {
              partOfSpeech: value.slice(0, divider).trim(),
              definition: value.slice(divider + 1).trim(),
              examples: [],
            },
      );
      last = { tag, sense: entry.senses.length - 1 };
      return;
    }
    if (tag === "example") {
      const sense = entry.senses[entry.senses.length - 1];
      if (!sense) return;
      sense.examples.push(value);
      last = { tag, sense: entry.senses.length - 1, example: sense.examples.length - 1 };
      return;
    }
    if (tag === "headword") headword = value;
    else if (tag === "gist") entry.gist = value;
    else if (tag === "pronunciation") entry.pronunciation = value;
    else if (tag !== "context") entry.etymology = value;
    // The gist carries the meaning in the passage. A CONTEXT line the model
    // writes anyway is still read as a field, so it (and its wrapped lines)
    // cannot run into a neighbor, but it is not kept: it would repeat the gist.
    last = { tag };
  });
  if (headword) entry.headword = headword;
  for (const key of ["gist", "pronunciation", "etymology"] as const) if (!entry[key]) delete entry[key];
  // The host's limits for a dictionary block; past them a live view would stop updating.
  entry.senses = entry.senses.filter((sense) => sense.definition).slice(0, MAX_SENSES);
  for (const sense of entry.senses) sense.examples = sense.examples.filter(Boolean).slice(0, MAX_EXAMPLES);
  return entry;
}

/** Whether the entry has something to read yet; a headword alone does not count. */
export function hasMeaning(entry: PluginDictionaryEntry): boolean {
  return Boolean(entry.gist || entry.senses.length);
}

/** A trailing bold marker the model closed after the value. */
function unwrap(value: string): string {
  return value.replace(/(?:\*\*|__)\s*$/, "").trim();
}

function append(
  entry: PluginDictionaryEntry,
  field: { tag: Tag; sense?: number; example?: number },
  extra: string,
): void {
  const join = (current: string | undefined) => (current ? `${current} ${extra}` : extra);
  if (field.tag === "sense") {
    const sense = entry.senses[field.sense!]!;
    sense.definition = join(sense.definition);
  } else if (field.tag === "example") {
    const sense = entry.senses[field.sense!]!;
    sense.examples[field.example!] = join(sense.examples[field.example!]);
  } else if (field.tag === "gist") entry.gist = join(entry.gist);
  else if (field.tag === "pronunciation") entry.pronunciation = join(entry.pronunciation);
  else if (field.tag === "etymology") entry.etymology = join(entry.etymology);
}
