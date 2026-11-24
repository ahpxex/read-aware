/**
 * KOReader's per-book sidecar (`<book>.sdr/metadata.<ext>.lua`): the book's
 * properties and its annotations. Current KOReader keeps one `annotations`
 * list; older versions kept highlights per page (`highlight`) and a
 * `bookmarks` list that carries their notes, which is read when the newer
 * list is absent.
 */
import { AppError, type HighlightColor, type HighlightStyle } from "@read-aware/core";
import { parseKoreaderDate } from "./device-dates";
import { luaArray, luaString, luaTable, LuaSyntaxError, parseLuaTable, type LuaTable } from "./lua-table";
import { noSkips, type ImportedAnnotation, type ImportedSource } from "./imported-annotations";

/** KOReader's highlight colours, onto the four the reader offers. */
const COLORS: Record<string, HighlightColor> = {
  yellow: "yellow",
  orange: "yellow",
  gray: "yellow",
  green: "green",
  olive: "green",
  cyan: "blue",
  blue: "blue",
  red: "pink",
  purple: "pink",
};

function placeOf(page: unknown): ImportedAnnotation["section"] {
  // A reflowable book's place is an XPointer into its DocFragment (spine item).
  if (typeof page === "string") {
    const fragment = /^\/body\/DocFragment\[(\d+)\]/.exec(page);
    return fragment ? { index: Number(fragment[1]) - 1 } : undefined;
  }
  // A paged document's (PDF) is its page number.
  if (typeof page === "number" && Number.isInteger(page) && page >= 1) return { index: page - 1 };
  return undefined;
}

function annotation(
  quote: string | undefined,
  note: string | undefined,
  fields: { datetime?: string; drawer?: string; color?: string; page?: unknown; pageno?: unknown },
): ImportedAnnotation | null {
  const body = note?.trim() || undefined;
  const passage = quote?.trim() || undefined;
  if (!passage && !body) return null;
  const color = fields.color ? COLORS[fields.color] : undefined;
  const style: HighlightStyle | undefined = fields.drawer === "underscore" ? "underline" : undefined;
  const createdAt = fields.datetime ? parseKoreaderDate(fields.datetime) : undefined;
  const section = passage ? placeOf(fields.page) : undefined;
  const position = typeof fields.pageno === "number" && Number.isFinite(fields.pageno) ? fields.pageno : undefined;
  return {
    kind: body ? "note" : "highlight",
    ...(passage ? { quote: passage } : {}),
    ...(body ? { body } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(color && !body ? { color } : {}),
    ...(style && !body ? { style } : {}),
    ...(position !== undefined && passage ? { position } : {}),
    ...(section ? { section } : {}),
  };
}

const fieldsOf = (entry: LuaTable) => ({
  datetime: luaString(entry.get("datetime")),
  drawer: luaString(entry.get("drawer")),
  color: luaString(entry.get("color")),
  page: entry.get("page"),
  pageno: entry.get("pageno"),
});

/** Old KOReader wrote "Page 12 <passage> @ <time>" as a bookmark's text when the user wrote none. */
function ownNote(bookmark: LuaTable): string | undefined {
  const text = luaString(bookmark.get("text"))?.trim();
  const passage = luaString(bookmark.get("notes"))?.trim();
  const datetime = luaString(bookmark.get("datetime"));
  if (!text || text === passage) return undefined;
  if (datetime && text.endsWith(`@ ${datetime}`) && (!passage || text.includes(passage))) return undefined;
  return text;
}

export function parseKoreaderSidecar(bytes: Uint8Array): ImportedSource {
  let root: LuaTable;
  try {
    root = parseLuaTable(bytes);
  } catch (error) {
    if (error instanceof LuaSyntaxError)
      throw new AppError("annotations/import-unrecognized", "Not a KOReader book settings file", { cause: error });
    throw error;
  }
  const props = luaTable(root.get("doc_props")) ?? luaTable(root.get("stats"));
  const docPath = luaString(root.get("doc_path"));
  if (!props && !docPath && !root.has("annotations") && !root.has("highlight") && !root.has("bookmarks"))
    throw new AppError("annotations/import-unrecognized", "Not a KOReader book settings file");
  const fileTitle = docPath
    ?.split(/[\\/]/)
    .at(-1)
    ?.replace(/\.[^.]+$/, "");
  const title = luaString(props?.get("title"))?.trim() || fileTitle || "";
  const authors = (luaString(props?.get("authors")) ?? "")
    .split("\n")
    .map((name) => name.trim())
    .filter(Boolean);

  const skipped = noSkips();
  const annotations: ImportedAnnotation[] = [];
  const add = (value: ImportedAnnotation | null) => {
    if (value) annotations.push(value);
    else skipped.unrecognized++;
  };
  const current = luaTable(root.get("annotations"));
  if (current) {
    for (const entry of luaArray(current)) {
      if (!(entry instanceof Map)) {
        skipped.unrecognized++;
        continue;
      }
      const note = luaString(entry.get("note"));
      // A page bookmark has no highlight drawer: it marks a page, not a passage.
      if (!luaString(entry.get("drawer"))) {
        if (note?.trim()) add(annotation(undefined, note, fieldsOf(entry)));
        else skipped.bookmarks++;
        continue;
      }
      add(annotation(luaString(entry.get("text")), note, fieldsOf(entry)));
    }
  } else {
    const bookmarks = luaArray(root.get("bookmarks")).filter((entry): entry is LuaTable => entry instanceof Map);
    const used = new Set<LuaTable>();
    const highlights = luaTable(root.get("highlight"));
    const pages = highlights ? [...highlights.keys()].sort((a, b) => Number(a) - Number(b)) : [];
    for (const page of pages)
      for (const entry of luaArray(highlights!.get(page))) {
        if (!(entry instanceof Map)) {
          skipped.unrecognized++;
          continue;
        }
        const text = luaString(entry.get("text"));
        const datetime = luaString(entry.get("datetime"));
        // KOReader paired them by time and passage.
        const bookmark = bookmarks.find(
          (candidate) =>
            !used.has(candidate) &&
            candidate.get("highlighted") === true &&
            luaString(candidate.get("datetime")) === datetime &&
            luaString(candidate.get("notes"))?.trim() === text?.trim(),
        );
        if (bookmark) used.add(bookmark);
        const pos0 = entry.get("pos0");
        add(
          annotation(text, bookmark ? ownNote(bookmark) : undefined, {
            ...fieldsOf(entry),
            page: typeof pos0 === "string" ? pos0 : typeof page === "number" ? page : undefined,
            pageno: typeof page === "number" ? page : undefined,
          }),
        );
      }
    for (const bookmark of bookmarks) {
      if (used.has(bookmark)) continue;
      const note = ownNote(bookmark);
      if (bookmark.get("highlighted") === true)
        add(annotation(luaString(bookmark.get("notes")), note, fieldsOf(bookmark)));
      else if (note) add(annotation(undefined, note, fieldsOf(bookmark)));
      else skipped.bookmarks++;
    }
  }
  return {
    kind: "koreader",
    skipped,
    books: annotations.length ? [{ title, authors, annotations }] : [],
  };
}

/** A sidecar is a Lua `return` of a table, opened by `--` comment lines or not. */
export const looksLikeKoreaderSidecar = (text: string) => /^\s*(?:--[^\n]*\n\s*)*return\s*\{/.test(text);
