/**
 * Arguments for any agent tool, drawn from the schema the tool declares.
 *
 * Every value satisfies the schema, so what a call meets is the tool itself and
 * not the argument check before it. Strings come from a pool picked by the
 * argument's name: mostly ids, versions and places that exist, so that calls
 * get somewhere, then ones that do not, the ways a model says "this book", and
 * text that breaks careless code.
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import fc from "fast-check";
import {
  BOOKMARK,
  BOOKS,
  COLLECTION,
  FILE,
  HERE,
  HIGHLIGHT,
  NOBODY,
  NOTE,
  NOVEL,
  NOVEL_MEMORY,
  THREAD,
  USER_MEMORY,
  type ToolWorld,
} from "./tool-world";

interface Schema {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  anyOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  multipleOf?: number;
  pattern?: string;
}

/** What only a live world knows: versions and revisions, which the tools ask to have back. */
export interface Tokens {
  contentVersion: string;
  annotation: string[];
  memory: string[];
  classification: string;
  profile: string;
}

export async function tokensOf({ deps }: ToolWorld): Promise<Tokens> {
  const annotation = await Promise.all([HIGHLIGHT, NOTE].map((id) => deps.annotations.inspectAnnotation(id)));
  const memory = await Promise.all([USER_MEMORY, NOVEL_MEMORY].map((id) => deps.memoryManagement.inspect(id)));
  return {
    contentVersion: (await deps.bookText.getNavigationToc(NOVEL)).contentVersion,
    annotation: annotation.map((entry) => entry!.revision),
    memory: memory.map((entry) => entry!.revision),
    classification: (await deps.bookClassification.inspect(NOVEL))!.revision,
    profile: (await deps.profile.readProfile()).revision,
  };
}

/** The same calls have to reach worlds whose revisions differ, so a call names the token and not its value. */
const TOKEN = /^token:(\w+):(\d+)$/;
export function withTokens(value: unknown, tokens: Tokens): unknown {
  if (typeof value === "string") {
    const match = TOKEN.exec(value);
    if (!match) return value;
    const token = tokens[match[1] as keyof Tokens];
    return Array.isArray(token) ? token[Number(match[2])] : token;
  }
  if (Array.isArray(value)) return value.map((item) => withTokens(item, tokens));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withTokens(item, tokens)]));
  return value;
}

/** Text that breaks careless code: astral characters, joiners, markup, patterns, control characters, sheer length. */
const AWKWARD = [
  "",
  " ",
  "\n\t",
  "𠮷",
  "👩‍👩‍👧‍👦",
  "é",
  "‮abc",
  "<script>alert(1)</script>",
  '"\\',
  "%_*?[](){}^$.|+",
  "__proto__",
  "constructor",
  "null",
  "\u0000",
  "../../etc/passwd",
  "🌊".repeat(200),
  "海".repeat(300),
  `${"x".repeat(119)}🌊`,
];
const WORDS = ["harbour", "the boats", "海", "镜子", "Mystery", "lamp", "Sea books", "She counted the boats.", "x"];

const BOOK_IDS = [...BOOKS, NOVEL, NOVEL, "current", "this", "当前", NOBODY];
const POOLS: Record<string, readonly string[]> = {
  bookId: BOOK_IDS,
  bookIds: BOOK_IDS,
  collectionId: [COLLECTION, COLLECTION, NOBODY],
  annotationId: [HIGHLIGHT, NOTE, NOBODY],
  bookmarkId: [BOOKMARK, BOOKMARK, NOBODY],
  memoryId: [USER_MEMORY, NOVEL_MEMORY, NOBODY],
  threadId: [THREAD, HERE, NOBODY],
  id: [FILE, THREAD, HERE, NOVEL, NOBODY, "a", "b", "c", "d"],
  providerId: ["open-library", "nobody"],
  contentVersion: ["token:contentVersion:0", "token:contentVersion:0", "v1"],
  cfi: ["epubcfi(fixture:0:0:14)", "epubcfi(fixture:1:0:22)", "epubcfi(fixture:2:0:10)", "epubcfi(/6/4)"],
  exact: ["She counted the boats.", "The lighthouse"],
  href: ["fixture:chapter:0", "nowhere.xhtml"],
  path: ["appearance.theme", "reading.theme", "reading.fontSize", "ai.preferences.followStreaming", "nope.nope"],
  value: ["dark", "light", "warm", "large", "true"],
  localDay: ["2026-09-01", "2026-02-30", "yesterday"],
  asOfDay: ["2026-09-01", "2026-02-30", "yesterday"],
  published: ["1999", "1999-05", "1999-05-20", "soon"],
  isbn: ["978-0-441-17271-9", "123"],
  language: ["en", "zh-Hans", "klingon!"],
  url: ["https://example.com/book.epub", "http://127.0.0.1/x", "file:///etc/passwd", "not a url"],
  filename: ["notes.txt", "笔记.md", "../x", "a/b"],
  mimeType: ["text/plain", "text/markdown", "nope"],
  section: ["appearance", "reading", "nope"],
};
/** Revisions by tool: one argument name, a different token for each. */
const REVISIONS: Record<string, readonly string[]> = {
  apply_annotation_changes: ["token:annotation:0", "token:annotation:1", "stale"],
  manage_memory: ["token:memory:0", "token:memory:1", `mem1:${"0".repeat(64)}`],
  classify_book: ["token:classification:0", `bcl1:${"0".repeat(64)}`],
  get_user_profile: ["token:profile:0", `profile2:${"0".repeat(64)}`],
  update_user_profile: ["token:profile:0", "token:profile:0", `profile2:${"0".repeat(64)}`],
  search_memory: [`mpg1:${"0".repeat(64)}`],
};
const PATTERNS: [RegExp, readonly string[]][] = [
  [/^\^hc1:/, [`hc1:${"0".repeat(64)}`]],
  [/^\^\[a-zA-Z\]/, ["pace", "goal", "depth"]],
];

const fits = (schema: Schema) => (value: string) =>
  value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity);

function text(schema: Schema, name: string, tool: string): fc.Arbitrary<string> {
  const revisions = name === "expectedRevision" ? REVISIONS[tool] : undefined;
  if (revisions) return fc.constantFrom(...revisions);
  if (schema.pattern) {
    const known = PATTERNS.find(([pattern]) => pattern.test(schema.pattern!));
    if (!known) throw new Error(`${tool}.${name}: no values for the pattern ${schema.pattern}`);
    return fc.constantFrom(...known[1]);
  }
  const within = fits(schema);
  const free = fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom(...WORDS.filter(within)) },
    { weight: 2, arbitrary: fc.constantFrom(...AWKWARD.filter(within)) },
    {
      weight: 1,
      arbitrary: fc
        .string({
          unit: "grapheme",
          minLength: schema.minLength ?? 0,
          maxLength: Math.min(schema.maxLength ?? 40, 40),
        })
        .filter(within),
    },
  );
  const pool = POOLS[name]?.filter(within);
  return pool?.length
    ? fc.oneof({ weight: 9, arbitrary: fc.constantFrom(...pool) }, { weight: 1, arbitrary: free })
    : free;
}

function number(schema: Schema): fc.Arbitrary<number> {
  const min = schema.minimum ?? (schema.type === "integer" ? -3 : -3.5);
  const max = schema.maximum ?? 1e9;
  const step = schema.multipleOf;
  if (step) return fc.integer({ min: Math.ceil(min / step), max: Math.floor(max / step) }).map((n) => n * step);
  const near = fc.integer({ min: Math.ceil(min), max: Math.min(max, Math.ceil(min) + 6) });
  const whole = fc.oneof(
    { weight: 6, arbitrary: near },
    { weight: 1, arbitrary: fc.integer({ min: Math.ceil(min), max }) },
  );
  return schema.type === "integer"
    ? whole
    : fc.oneof(
        { weight: 3, arbitrary: whole },
        { weight: 1, arbitrary: fc.double({ min, max: Math.min(max, min + 6), noNaN: true }) },
      );
}

/** One valid place in the novel, whole: its parts chosen apart would almost never agree. */
const PLACE = {
  bookId: NOVEL,
  contentVersion: "token:contentVersion:0",
  cfi: "epubcfi(fixture:1:0:22)",
  textQuote: { exact: "She counted the boats." },
};

function valueOf(schema: Schema, name: string, tool: string): fc.Arbitrary<unknown> {
  if ("const" in schema) return fc.constant(schema.const);
  if (schema.enum) return fc.constantFrom(...schema.enum);
  if (schema.anyOf) return fc.oneof(...schema.anyOf.map((member) => valueOf(member, name, tool)));
  switch (schema.type) {
    case "string":
      return text(schema, name, tool);
    case "integer":
    case "number":
      return number(schema);
    case "boolean":
      return fc.boolean();
    case "null":
      return fc.constant(null);
    case "array":
      return fc.array(valueOf(schema.items!, name, tool), {
        minLength: schema.minItems ?? 0,
        maxLength: Math.min(schema.maxItems ?? 4, Math.max(4, schema.minItems ?? 0)),
      });
    case "object": {
      const record = fc.record(
        Object.fromEntries(
          Object.entries(schema.properties ?? {}).map(([key, member]) => [key, valueOf(member, key, tool)]),
        ),
        { requiredKeys: schema.required ?? [] },
      );
      return name === "range" ? fc.oneof(fc.constant(PLACE), record) : record;
    }
    default:
      throw new Error(`${tool}.${name}: no values for ${JSON.stringify(schema)}`);
  }
}

const version = "token:contentVersion:0";
const aBook = fc.constantFrom(NOVEL, "current", "本书", NOVEL);
const some = <T>(...values: T[]) => fc.constantFrom(...values);
/** A descriptor as a listing tool hands it out; sections 2 and 3 lie past the reader. */
const descriptor = fc.record({
  bookId: some<string>(NOVEL),
  contentVersion: some(version),
  sectionIndex: fc.nat({ max: 4 }),
  index: fc.nat({ max: 3 }),
});
const section = fc.record(
  { bookId: aBook, contentVersion: some(version), sectionIndex: fc.nat({ max: 4 }), offset: fc.nat({ max: 3 }) },
  { requiredKeys: ["bookId", "contentVersion", "sectionIndex"] },
);
const memoryChange = fc.constantFrom(0, 1).chain((which) =>
  fc
    .constantFrom(
      { action: "inspect" },
      { action: "correct", content: "Prefers long answers 🌊." },
      { action: "setPinned", pinned: true },
      { action: "forget" },
    )
    .map((change) => ({
      memoryId: [USER_MEMORY, NOVEL_MEMORY][which],
      ...(change.action === "inspect" ? {} : { expectedRevision: `token:memory:${which}` }),
      ...change,
    })),
);
const label = some("harbour", "海", "keeper", "boats", "lamp", "灯", "dawn");
const place = { chapterIndex: fc.nat({ max: 4 }), paragraph: fc.nat({ max: 3 }) };
/** Where a figure's items say they come from: mostly places there are, since one wrong place refuses the figure. */
const figurePlace = {
  chapterIndex: fc.oneof({ weight: 12, arbitrary: fc.nat({ max: 1 }) }, { weight: 1, arbitrary: fc.nat({ max: 4 }) }),
  paragraph: fc.oneof({ weight: 12, arbitrary: fc.nat({ max: 1 }) }, { weight: 1, arbitrary: fc.nat({ max: 3 }) }),
};
const figureItem = fc.record(
  {
    text: label,
    when: some("1999", "May", "第一章"),
    value: fc.integer({ min: 0, max: 100 }),
    shape: some("rising", "falling"),
    x: some("low", "high"),
    y: some("low", "high"),
    ...figurePlace,
  },
  { requiredKeys: ["text", "when", "value", "shape", "x", "y"] },
);
const AXIS = { name: "time", low: "less", high: "more" };

/**
 * Whole calls as a model makes them. Where several arguments have to agree (a
 * revision with the thing it is of, a descriptor with its book), values chosen
 * apart almost never do, and the tool would only ever refuse.
 */
const LIKELY: Record<string, fc.Arbitrary<Record<string, unknown>>> = {
  list_book_images: section,
  query_book_references: fc.oneof(
    section.map((request) => ({ request: { operation: "list", ...request } })),
    descriptor.map((reference) => ({ request: { operation: "read", reference } })),
  ),
  read_book_image: descriptor.map((image) => ({ image })),
  present_book_image: fc.record({ image: descriptor, caption: some("The chart", "海图", "👩‍👩‍👧‍👦") }),
  manage_memory: memoryChange,
  classify_book: some(
    { action: "inspect", bookId: NOVEL },
    { action: "inspect", bookId: "current" },
    {
      action: "classify",
      bookId: NOVEL,
      narrativity: "expository",
      expectedRevision: "token:classification:0",
    },
  ),
  update_user_profile: some({ summary: "Reads at dawn 🌅.", expectedRevision: "token:profile:0" }),
  apply_annotation_changes: some(
    { changes: [{ op: "remove", annotationId: HIGHLIGHT }] },
    {
      changes: [
        { op: "remove", annotationId: HIGHLIGHT },
        { op: "remove", annotationId: NOTE },
      ],
    },
    { changes: [{ op: "updateNote", annotationId: NOTE, expectedRevision: "token:annotation:1", body: "灯 🌊" }] },
    {
      changes: [
        { op: "recolorHighlight", annotationId: HIGHLIGHT, expectedRevision: "token:annotation:0", color: "blue" },
      ],
    },
  ),
  open_book: fc.oneof(
    fc.record({ bookId: aBook }, { requiredKeys: [] }),
    fc.record({ bookId: aBook, chapterIndex: fc.nat({ max: 4 }) }),
    some({ bookId: "current", location: PLACE }, { location: PLACE }, { bookId: NOVEL, location: PLACE }),
  ),
  read_chapter: fc.record(
    { bookId: aBook, ...place, sentence: fc.nat({ max: 2 }) },
    { requiredKeys: ["bookId", "chapterIndex"] },
  ),
  list_book_navigation_targets: fc.record(
    { bookId: aBook, contentVersion: some(version), kind: some("sections", "pages"), offset: fc.nat({ max: 5 }) },
    { requiredKeys: ["bookId", "contentVersion", "kind"] },
  ),
  update_settings: some(
    { changes: [{ path: "appearance.theme", value: "dark" }] },
    { changes: [{ path: "reading.theme", value: "light", target: { kind: "book", bookId: "current" } }] },
    { changes: [{ path: "reading.fontSize", value: "large", target: { kind: "global" } }] },
  ),
  get_host_capabilities: fc.oneof(
    fc.constant({}),
    fc.record({ query: some("tags", "书签", "get_toc", "👩‍👩‍👧‍👦") }),
    fc.record({ groups: some(["settings"], ["marks", "bookmarks"], ["organize", "cleanup", "reader"]) }),
  ),
  draw_figure: fc.record({
    kind: some("timeline", "map", "flow", "bars", "trend", "curves", "matrix"),
    title: some("The harbour", "海"),
    bookId: aBook,
    items: fc.uniqueArray(figureItem, { minLength: 3, maxLength: 4, selector: (item) => item.text }),
    x: fc.constant(AXIS),
    y: fc.constant(AXIS),
  }),
};

/** Arguments the tool's schema accepts: half as a model would write them, half as nobody would. */
export function argumentsFor(tool: AgentTool): fc.Arbitrary<Record<string, unknown>> {
  const any = valueOf(tool.parameters as Schema, "", tool.name) as fc.Arbitrary<Record<string, unknown>>;
  const likely = LIKELY[tool.name];
  return likely ? fc.oneof(likely, any) : any;
}
