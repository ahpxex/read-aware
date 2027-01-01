/**
 * 章节全文检索的共享定义。已发布的书籍正文由原生端检索（crates/store
 * book_text_search.rs，与此处逐条同义：同样的命中、顺序、UTF-16 偏移与片段），
 * 两侧共用 text-search-vectors.json 里的用例，语义改动必须两边一起改、重新生成用例。
 * 设计目标是"减少模型的检索往返"而不是搜索引擎级排序：
 *   1. 一次接收多个查询变体，合并去重；
 *   2. 大小写与弯直引号不影响命中（`foldPrinted`）：句首、标题里的词也找得到。
 *      查询里写了大写的（"US"、"AI"），原样出现的排在前面，别的写法排在后面；
 *   3. 精确子串之外有词元级回退（CJK 长短语换个说法就 miss 的主因），
 *      模型不必自己换词重试；
 *   4. 命中带章内偏移，工具层可换算成 read_chapter 的分片号直接跳读。
 */

import { foldPrinted, straightenQuotes } from "./search-fold";

export interface ChapterLike {
  title?: string;
  text: string;
}

export interface ChapterHit {
  chapterIndex: number;
  chapterTitle?: string;
  snippet: string;
  offset: number;
  match: "exact" | "partial";
}

const SNIPPET_RADIUS = 160;
const MAX_HITS_PER_CHAPTER_PER_QUERY = 3;
const DEDUPE_BUCKET_CHARS = 200;

/** 词元化：按标点/空白切，丢弃单字符碎片。CJK 不分词 —— 靠标点边界就够用。 */
function tokenize(query: string): string[] {
  return query
    .split(/[\s,.。，！？!?；;：:、"'“”‘’()（）《》〈〉【】[\]\-—…·]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

/** A surrogate pair's second half: an offset there would split the character. */
const splitsPair = (text: string, at: number) =>
  at > 0 && at < text.length && /[\uDC00-\uDFFF]/.test(text[at]!) && /[\uD800-\uDBFF]/.test(text[at - 1]!);

/** The match with `SNIPPET_RADIUS` units on each side, never splitting a character. */
function snippetAround(text: string, offset: number, matchLength: number): string {
  let start = Math.max(0, offset - SNIPPET_RADIUS);
  let end = Math.min(text.length, offset + matchLength + SNIPPET_RADIUS);
  if (splitsPair(text, start)) start--;
  if (splitsPair(text, end)) end++;
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

function* findTextSteps(text: string, query: string, from = 0): Generator<undefined, number, unknown> {
  const chunkSize = 32768;
  while (from <= text.length - query.length) {
    yield undefined;
    const end = Math.min(from + chunkSize, text.length - query.length + 1);
    const at = text.slice(from, end + query.length - 1).indexOf(query);
    if (at !== -1) return from + at;
    from = end;
  }
  return -1;
}

/** Every step at once. */
function finish<T>(steps: Generator<undefined, T, unknown>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** `foldPrinted` of a whole text, a piece at a time. */
function* foldSteps(text: string): Generator<undefined, string, unknown> {
  const pieces: string[] = [];
  for (let from = 0; from < text.length; ) {
    yield undefined;
    let end = Math.min(from + 32768, text.length);
    if (splitsPair(text, end)) end++;
    pieces.push(foldPrinted(text.slice(from, end)));
    from = end;
  }
  return pieces.join("");
}

/** Whether a word goes on at `at`: letters on both sides, and no new capital as in "CodeSmell". */
const insideWord = (text: string, at: number) => {
  if (at === 0) return false;
  const before = text.slice(splitsPair(text, at - 1) ? at - 2 : at - 1, at);
  const here = text.slice(at, at + 2);
  if (!/^[\p{Lowercase}\p{Uppercase}]/u.test(before)) return false;
  return /^\p{Lowercase}/u.test(here) || (/^\p{Uppercase}/u.test(here) && !/^\p{Lowercase}/u.test(before));
};

/** A query, or a token of one, and how it is looked for. */
interface Needle {
  written: string;
  folded: string;
  /** Written with capitals, it asks for that first: "US" is not "us". */
  capitals: boolean;
}
const needleOf = (written: string): Needle => ({
  written: straightenQuotes(written),
  folded: foldPrinted(written),
  capitals: written.toLowerCase() !== written,
});

/**
 * Where the needle stands from `from` on, and whether as it was asked for.
 * Otherwise written, it is no match inside a word: "AI" is not in "said".
 */
function* placeSteps(
  text: string,
  folded: string,
  needle: Needle,
  from = 0,
): Generator<undefined, { at: number; asAsked: boolean } | null, unknown> {
  for (;;) {
    const at = yield* findTextSteps(folded, needle.folded, from);
    if (at === -1) return null;
    const asWritten = straightenQuotes(text.slice(at, at + needle.written.length)) === needle.written;
    if (asWritten || !insideWord(text, at)) return { at, asAsked: asWritten || !needle.capitals };
    from = at + 1;
  }
}

function* searchChapterSteps(
  chapters: ChapterLike[],
  queries: string[],
  limit = 16,
): Generator<undefined, ChapterHit[], unknown> {
  const cleanQueries = [...new Set(queries.map((q) => q.trim()).filter(Boolean))];
  if (!cleanQueries.length) return [];

  const asked: ChapterHit[] = [];
  const otherwise: ChapterHit[] = [];
  const partial: ChapterHit[] = [];
  const seen = new Set<string>();
  const push = (list: ChapterHit[], hit: ChapterHit) => {
    const key = `${hit.chapterIndex}:${Math.floor(hit.offset / DEDUPE_BUCKET_CHARS)}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push(hit);
  };
  const hitAt = (chapterIndex: number, text: string, at: number, length: number, match: ChapterHit["match"]) => ({
    chapterIndex,
    chapterTitle: chapters[chapterIndex]!.title,
    snippet: snippetAround(text, at, length),
    offset: at,
    match,
  });

  const texts: { text: string; folded: string }[] = [];
  for (const chapter of chapters) {
    const { text } = chapter;
    texts.push({ text, folded: yield* foldSteps(text) });
  }

  for (const query of cleanQueries) {
    const needle = needleOf(query);

    // 1) 精确子串：每章最多取前几处，按查询原样写的与别的写法各取各的
    const places = { asked: [] as [number, number][], otherwise: [] as [number, number][] };
    for (const [chapterIndex, { text, folded }] of texts.entries()) {
      yield undefined;
      const next = { asked: 0, otherwise: 0 };
      const count = { asked: 0, otherwise: needle.capitals ? 0 : MAX_HITS_PER_CHAPTER_PER_QUERY };
      let from = 0;
      while (Math.min(count.asked, count.otherwise) < MAX_HITS_PER_CHAPTER_PER_QUERY) {
        const place = yield* placeSteps(text, folded, needle, from);
        if (!place) break;
        const kind = place.asAsked ? "asked" : "otherwise";
        if (count[kind] < MAX_HITS_PER_CHAPTER_PER_QUERY && place.at >= next[kind]) {
          count[kind]++;
          next[kind] = place.at + query.length;
          places[kind].push([chapterIndex, place.at]);
        }
        from = place.at + 1;
      }
    }
    for (const [chapterIndex, at] of places.asked)
      push(asked, hitAt(chapterIndex, texts[chapterIndex]!.text, at, query.length, "exact"));
    for (const [chapterIndex, at] of places.otherwise)
      push(otherwise, hitAt(chapterIndex, texts[chapterIndex]!.text, at, query.length, "exact"));
    if (places.asked.length || places.otherwise.length) continue;

    // 2) 回退：词元 AND（≥4 个词元时放宽到过半）——按章判定，片段取首个词元附近
    const tokens = tokenize(query).map(needleOf);
    if (tokens.length < 2) continue;
    const required = tokens.length >= 4 ? Math.ceil(tokens.length / 2) : tokens.length;
    for (const [chapterIndex, { text, folded }] of texts.entries()) {
      yield undefined;
      const present: { length: number; at: number }[] = [];
      for (const token of tokens) {
        const place = yield* placeSteps(text, folded, token);
        if (place) present.push({ length: token.written.length, at: place.at });
      }
      if (present.length < required) continue;
      const { at, length } = present[0]!;
      push(partial, hitAt(chapterIndex, text, at, length, "partial"));
    }
  }

  return [...asked, ...otherwise, ...partial].slice(0, limit);
}

export function searchChapters(chapters: ChapterLike[], queries: string[], limit = 16): ChapterHit[] {
  return finish(searchChapterSteps(chapters, queries, limit));
}

/** Same matching and ranking as the synchronous API, with cooperative cancellation. */
export async function searchChaptersAsync(
  chapters: ChapterLike[],
  queries: string[],
  limit = 16,
  signal?: AbortSignal,
): Promise<ChapterHit[]> {
  signal?.throwIfAborted();
  let deadline = performance.now() + 8;
  const steps = searchChapterSteps(chapters, queries, limit);
  let step = steps.next();
  while (!step.done) {
    signal?.throwIfAborted();
    if (performance.now() >= deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      deadline = performance.now() + 8;
    }
    step = steps.next();
  }
  signal?.throwIfAborted();
  return step.value;
}

export interface TurnLike {
  content: string;
  attachments?: Array<{ text: string }>;
}

/**
 * 历史对话原话检索的共享匹配（ConversationPort.searchTurns 的实现核心）。
 * 与 searchChapters 同一套哲学：多查询变体合并、精确子串优先、词元 AND
 * 回退（"你上次怎么说伊万的动机来着"这种口语查询逐字永远 miss——词元
 * 回退才是可用性的下限）。eval 的内存端口与产品端口都必须走这一个实现，
 * 匹配语义在接缝两侧不许漂移。
 */
export function searchTurnRecords<T extends TurnLike>(
  turns: T[],
  queries: string[],
  limit = 10,
): Array<T & { match: "exact" | "partial" }> {
  const cleanQueries = [...new Set(queries.map((query) => query.trim()).filter(Boolean))];
  if (!cleanQueries.length) return [];
  const texts = turns.map((turn) => {
    const text = [turn.content, ...(turn.attachments?.map((attachment) => attachment.text) ?? [])].join("\n");
    return { turn, text, folded: foldPrinted(text) };
  });
  /** Whether the text has the needle as it was asked for, otherwise written, or not at all. */
  const has = (text: string, folded: string, needle: Needle): "asked" | "otherwise" | null => {
    let found: "otherwise" | null = null;
    for (let from = 0; ; ) {
      const place = finish(placeSteps(text, folded, needle, from));
      if (!place) return found;
      if (place.asAsked) return "asked";
      found = "otherwise";
      from = place.at + 1;
    }
  };

  const asked: Array<T & { match: "exact" | "partial" }> = [];
  const otherwise: Array<T & { match: "exact" | "partial" }> = [];
  const partial: Array<T & { match: "exact" | "partial" }> = [];
  const seen = new Set<T>();
  for (const query of cleanQueries) {
    const needle = needleOf(query);
    let queryHasExact = false;
    for (const { turn, text, folded } of texts) {
      if (seen.has(turn)) continue;
      const found = has(text, folded, needle);
      if (!found) continue;
      queryHasExact = true;
      seen.add(turn);
      (found === "asked" ? asked : otherwise).push({ ...turn, match: "exact" });
    }
    if (queryHasExact) continue;
    const tokens = tokenize(query).map(needleOf);
    if (tokens.length < 2) continue;
    const required = tokens.length >= 4 ? Math.ceil(tokens.length / 2) : tokens.length;
    for (const { turn, text, folded } of texts) {
      if (seen.has(turn)) continue;
      if (tokens.filter((token) => has(text, folded, token)).length < required) continue;
      seen.add(turn);
      partial.push({ ...turn, match: "partial" });
    }
  }
  return [...asked, ...otherwise, ...partial].slice(0, limit);
}
