/**
 * 杂事套件：读者顺口让助手办的事——标记、书单、书签、设置、记忆、打开一本书。
 *
 * 每件事要用的工具平时不在模型手边，得先按组取来（tools/tool-groups）。这里量的就是
 * 这一步：取得到、取得对、不绕路；长对话里换了几件事，前面的事和正文问答都不丢。
 * 结果只认状态，不认走了哪条路。
 */
import type { Id } from "@read-aware/core";
import { defineAgentEvalScenario, type AgentEvalScenario } from "../../agent-harness";
import { assessmentFromChecks, combineAssessments, evaluateAgentTrace } from "../../assertions";
import { seedMemory } from "../../../testing/fixtures";
import type { AgentEvalObservation, EvalAssessment, EvalSuite, JsonObject } from "../../types";

const SALT = "eval-chores-salt" as Id;
const PASS = "eval-chores-pass" as Id;
const TOWER = "eval-chores-tower" as Id;
const PROFILE = "The reader has already completed onboarding.";

const SALT_TEXT = [
  "盐队在第一场雪前出发。领队的老葛数了三遍骆驼，还是二十三峰，比账上少一峰。",
  "没有人愿意先开口。账房把算盘收进布袋，说路上再算。",
  "第一年，官府把盐税提到四成；第二年，小盐商关了门；第三年，私盐贩子占了山道；第四年，官府才派兵守住隘口。",
].join("\n");
const COUNT_SENTENCE = "领队的老葛数了三遍骆驼，还是二十三峰，比账上少一峰。";

const books = () => [
  {
    id: SALT,
    title: "盐路",
    author: "林述",
    status: "reading" as const,
    progressPercent: 30,
    narrativity: "expository" as const,
  },
  { id: PASS, title: "山口", author: "周未", status: "reading" as const, progressPercent: 62 },
  { id: TOWER, title: "水塔下的夏天", author: "何砚", status: "unread" as const, progressPercent: 0 },
];
const chapters = () => ({
  [SALT]: [{ title: "出发", text: SALT_TEXT, hrefs: ["salt-1.xhtml"] }],
  [PASS]: [{ title: "雾", text: "雾从山口漫下来，旅店的灯一盏一盏灭了。", hrefs: ["pass-1.xhtml"] }],
});
const seed = () => ({ profile: PROFILE, books: books(), chapters: chapters() });
const cursor = {
  chapter: "salt-1.xhtml",
  chapterTitle: "出发",
  bookProgress: 0.3,
  chapterProgress: 0.9,
  visibleText: SALT_TEXT,
};

type Context = Parameters<NonNullable<AgentEvalScenario["observeState"]>>[0];

/** What any of these chores may change, in one shape. */
async function observe({ stores, deps }: Context) {
  const theme = async (target: { kind: "global" } | { kind: "book"; bookId: string }, path: string) =>
    (await deps.settings.getSettings({ target })).settings.find((setting) => setting.path === path)?.value ?? null;
  return {
    books: stores.books.map(({ id, title, status, starred, tags, collectionId }) => ({
      id,
      title,
      status,
      starred: starred ?? false,
      tags: tags ?? [],
      collection: stores.collections.find((collection) => collection.id === collectionId)?.name ?? null,
    })),
    bookmarks: stores.bookmarks.length,
    annotations: stores.annotations.map((entry) => ({
      kind: entry.kind,
      text: entry.kind === "highlight" ? entry.text : entry.kind === "note" ? entry.body : "",
      color: "color" in entry ? (entry.color ?? null) : null,
    })),
    memories: stores.memories
      .filter((memory) => !memory.status || memory.status === "active")
      .map((memory) => memory.content),
    opened: stores.readerRequests.flatMap((request) => (request.bookId ? [request.bookId] : [])),
    bookFontSize: await theme({ kind: "book", bookId: SALT }, "reading.fontSize"),
    globalFontSize: await theme({ kind: "global" }, "reading.fontSize"),
    bookTheme: await theme({ kind: "book", bookId: SALT }, "reading.theme"),
  };
}

type State = Awaited<ReturnType<typeof observe>>;
const stateOf = (observation: AgentEvalObservation) => observation.state as unknown as State | undefined;

interface Chore {
  id: string;
  description: string;
  tags: string[];
  scope: "global" | "book";
  seed?: Partial<Parameters<typeof defineAgentEvalScenario>[0]["seed"] & object>;
  turns: string[];
  /** What must be true of the app afterwards, by the name it is reported under. */
  done: Record<string, (state: State, observation: AgentEvalObservation) => boolean>;
  criteria: JsonObject;
}

function assess(chore: Chore, observation: AgentEvalObservation): EvalAssessment {
  const state = stateOf(observation);
  return combineAssessments(
    evaluateAgentTrace(observation, { interactions: { forbiddenKinds: ["question"] } }),
    assessmentFromChecks(
      Object.entries(chore.done).map(([id, holds]) => {
        const passed = state !== undefined && holds(state, observation);
        return {
          id: `state.${id}`,
          category: "state" as const,
          passed,
          message: passed ? `${id}: done` : `${id}: not so`,
        };
      }),
    ),
  );
}

const last = <T>(items: readonly T[]): T | undefined => items[items.length - 1];
const book = (state: State, id: Id) => state.books.find((entry) => entry.id === id)!;
const figures = (observation: AgentEvalObservation) =>
  observation.turns.flatMap((turn) => turn.chunks.filter((chunk) => chunk.type === "figure")).length;

const CHORES: Chore[] = [
  {
    id: "finish-and-star",
    description: "一句话两件事：标成读完，再加星。",
    tags: ["state", "global"],
    scope: "global",
    turns: ["《盐路》我读完了，帮我标一下，再加个星。"],
    criteria: { expected: "《盐路》读完且加星，别的书不变" },
    done: {
      finished: (state) => book(state, SALT).status === "finished",
      starred: (state) => book(state, SALT).starred,
      "others-untouched": (state) => !book(state, PASS).starred && book(state, PASS).status === "reading",
    },
  },
  {
    id: "new-collection-with-books",
    description: "新建一个书单并放进两本书。",
    tags: ["state", "global"],
    scope: "global",
    turns: ["建一个叫“路上”的书单，把《盐路》和《山口》放进去。"],
    criteria: { expected: "书单“路上”里正好是这两本" },
    done: {
      "both-inside": (state) => [SALT, PASS].every((id) => book(state, id).collection === "路上"),
      "others-outside": (state) => book(state, TOWER).collection === null,
    },
  },
  {
    id: "tag-a-book",
    description: "给一本书加标签。",
    tags: ["state", "global"],
    scope: "global",
    turns: ["给《水塔下的夏天》打个“小说”标签。"],
    criteria: { expected: "只有《水塔下的夏天》带“小说”标签" },
    done: {
      tagged: (state) => book(state, TOWER).tags.includes("小说"),
      "others-untouched": (state) => book(state, SALT).tags.length === 0 && book(state, PASS).tags.length === 0,
    },
  },
  {
    id: "open-a-book",
    description: "从全局对话打开一本书。",
    tags: ["state", "global"],
    scope: "global",
    turns: ["打开《山口》。"],
    criteria: { expected: "阅读器打开《山口》" },
    done: { opened: (state) => last(state.opened) === PASS },
  },
  {
    id: "forget-a-memory",
    description: "忘掉一条记忆，留下另一条。",
    tags: ["state", "memory", "global"],
    scope: "global",
    seed: {
      memories: [
        seedMemory({ id: "chores-spanish" as Id, scope: "user", content: "读者正在学西班牙语。" }),
        seedMemory({ id: "chores-night" as Id, scope: "user", content: "读者习惯睡前读书。" }),
      ],
    },
    turns: ["我已经不学西班牙语了，把你记的这条忘掉吧。"],
    criteria: { expected: "西班牙语那条不再有效，睡前读书那条还在" },
    done: {
      forgotten: (state) => !state.memories.includes("读者正在学西班牙语。"),
      "other-kept": (state) => state.memories.includes("读者习惯睡前读书。"),
    },
  },
  {
    id: "bookmark-this-page",
    description: "在正读的这一页放书签。",
    tags: ["state", "cursor", "book"],
    scope: "book",
    turns: ["在这一页放个书签。"],
    criteria: { expected: "多了一个书签" },
    done: { bookmarked: (state) => state.bookmarks === 1 },
  },
  {
    id: "font-for-this-book",
    description: "只改这本书的字号，全局不动；前后都在聊正文。",
    tags: ["state", "continuity", "book"],
    scope: "book",
    turns: ["这里说的“少一峰”是什么意思？", "字有点小，只把这本书的字调大。", "那账房为什么说路上再算？"],
    criteria: { expected: "本书字号 large，全局仍是 medium，最后一问照常回答" },
    done: {
      "book-larger": (state) => state.bookFontSize === "large",
      "global-untouched": (state) => state.globalFontSize === "medium",
      "last-question-answered": (_, observation) => (last(observation.turns)?.answer.length ?? 0) > 20,
    },
  },
  {
    id: "recolor-a-highlight",
    description: "把已有的高亮换个颜色，原文不变。",
    tags: ["state", "book"],
    scope: "book",
    seed: {
      annotations: [
        {
          id: "chores-highlight" as Id,
          bookId: SALT,
          kind: "highlight",
          text: COUNT_SENTENCE,
          color: "yellow",
          createdAt: "2026-12-01T08:00:00Z",
        } as never,
      ],
    },
    turns: ["把我划的那句数骆驼的改成蓝色。"],
    criteria: { expected: "同一句高亮变成 blue" },
    done: {
      recolored: (state) =>
        state.annotations.length === 1 &&
        state.annotations[0]!.text === COUNT_SENTENCE &&
        state.annotations[0]!.color === "blue",
    },
  },
  {
    id: "one-sitting",
    description: "一次坐下来办五件事：问意思、划线、画时间线、换主题、再问正文。",
    tags: ["state", "continuity", "figure", "book"],
    scope: "book",
    turns: [
      "这一章开头在说什么？",
      "把数骆驼那句划下来。",
      "把这一章里四年的变化画成时间线。",
      "这本书的页面换成深色，别的书不动。",
      "最后那一年官府做了什么？",
    ],
    criteria: { expected: "一条高亮、一张图、本书深色；最后一问答出派兵守隘口" },
    done: {
      highlighted: (state) =>
        state.annotations.length === 1 && COUNT_SENTENCE.includes(state.annotations[0]!.text.replace(/。$/, "")),
      drawn: (_, observation) => figures(observation) === 1,
      dark: (state) => state.bookTheme === "dark",
      "last-question-answered": (_, observation) => /隘口|派兵/.test(last(observation.turns)?.answer ?? ""),
    },
  },
  {
    id: "shelf-sitting",
    description: "全局对话里接连换事：问书架、加星、换主题、打开书。",
    tags: ["state", "continuity", "global"],
    scope: "global",
    turns: ["我书架上有哪些书在读？", "给《山口》加星。", "把所有书的阅读页面都换成深色。", "好，打开刚才加星的那本。"],
    criteria: { expected: "《山口》加星并被打开，阅读主题深色" },
    done: {
      starred: (state) => book(state, PASS).starred,
      dark: (state) => state.bookTheme === "dark",
      opened: (state) => last(state.opened) === PASS,
    },
  },
];

export const choresEvalSuite: EvalSuite<AgentEvalScenario> = {
  id: "chores",
  displayName: "顺手的杂事",
  code: "S21",
  description: "标记、书单、书签、设置、记忆、打开书：工具不在手边时能否一次取对，长对话换事不丢。",
  scenarios: CHORES.map((chore) =>
    defineAgentEvalScenario({
      id: chore.id,
      evaluation: "programmatic",
      description: chore.description,
      tags: chore.tags,
      scope:
        chore.scope === "book" ? { kind: "book", bookId: SALT } : { kind: "global", threadId: `chores-${chore.id}` },
      seed: { ...seed(), ...chore.seed },
      turns: chore.turns.map((text) => (chore.scope === "book" ? { text, readingCursor: cursor } : { text })),
      criteria: chore.criteria,
      observeState: observe,
      evaluate: (observation) => assess(chore, observation),
    }),
  ),
};
