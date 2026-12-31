/**
 * What a plugin sets in among a book's text, checked where it comes in: the
 * registration, and the notes a request is answered with. The plugin's words
 * are data; how they look and where they stand is the reader's.
 */
import { AppError } from "@read-aware/core";
import type { PluginPageContent, PluginPageNote, PluginPagePlacement, PluginPageRequest } from "./plugin-types";

const CONTRIBUTION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PLACEMENTS: readonly PluginPagePlacement[] = ["below", "beside", "margin", "above"];
/** Far more than a paragraph's translation; what stops a runaway answer from filling a chapter. */
const MAX_NOTE_LENGTH = 20_000;
const MAX_WORD_LENGTH = 200;

const invalid = (message: string) => new AppError("plugin/invalid-input", message);

/** Runtime gate for registrations coming from untyped plugin JS. */
export function normalizePageContent(value: PluginPageContent): PluginPageContent {
  if (!value || typeof value !== "object") throw invalid("Page content must be an object");
  const { id, title, icon, placements, provide, options, state } = value;
  if (typeof id !== "string" || !CONTRIBUTION_ID.test(id))
    throw invalid("Page content id must be lowercase letters, digits and hyphens");
  if (!title || (typeof title !== "string" && typeof title !== "object"))
    throw invalid("Page content requires a title");
  if (
    !Array.isArray(placements) ||
    !placements.length ||
    placements.some((placement) => !PLACEMENTS.includes(placement)) ||
    new Set(placements).size !== placements.length
  )
    throw invalid(`Page content placements must be distinct values of ${PLACEMENTS.join(", ")}`);
  if (typeof provide !== "function") throw invalid("Page content must provide provide()");
  if (options !== undefined && typeof options !== "function") throw invalid("Page content options must be a function");
  return {
    id,
    title,
    ...(typeof icon === "string" && icon ? { icon } : {}),
    placements: [...placements],
    provide,
    ...(options ? { options } : {}),
    ...(state === undefined ? {} : { state }),
  };
}

const languageOf = (value: unknown) => (typeof value === "string" && value.trim() ? { language: value.trim() } : {});

/** One passage's note, or null when there is nothing in it to show. Throws on a malformed one. */
export function normalizePageNote(value: unknown, textLength: number): PluginPageNote | null {
  if (value === null || value === undefined) return null;
  const note = value as Partial<PluginPageNote>;
  if (note.kind === "text") {
    if (typeof note.text !== "string" || note.text.length > MAX_NOTE_LENGTH)
      throw invalid(`A page note must be text of at most ${MAX_NOTE_LENGTH} characters`);
    const text = note.text.trim();
    return text ? { kind: "text", text, ...languageOf(note.language) } : null;
  }
  if (note.kind === "words") {
    if (!Array.isArray(note.words)) throw invalid("A page note's words must be an array");
    let end = 0;
    const words = note.words.map((word) => {
      if (
        !Number.isInteger(word?.start) ||
        !Number.isInteger(word.end) ||
        word.start < end ||
        word.end <= word.start ||
        word.end > textLength ||
        typeof word.text !== "string" ||
        word.text.length > MAX_WORD_LENGTH
      )
        throw invalid("A page note's words must be ordered spans of its passage, each with a few words of text");
      end = word.end;
      return { start: word.start, end: word.end, text: word.text.replace(/\s+/g, " ").trim() };
    });
    const shown = words.filter((word) => word.text);
    return shown.length ? { kind: "words", words: shown, ...languageOf(note.language) } : null;
  }
  throw invalid("A page note must be of kind text or words");
}

/** A request's answer: the notes there are, by passage id. Throws when any of them is malformed. */
export function normalizePageNotes(
  answer: unknown,
  passages: PluginPageRequest["passages"],
): Record<string, PluginPageNote> {
  if (!answer || typeof answer !== "object") throw invalid("Page notes must be an object by passage id");
  return Object.fromEntries(
    passages.flatMap(({ id, text }) => {
      const note = normalizePageNote((answer as Record<string, unknown>)[id], text.length);
      return note ? [[id, note] as const] : [];
    }),
  );
}
