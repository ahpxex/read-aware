import type { Id } from "@read-aware/core";
import type { BookOverview, TurnRecord } from "../../../ports";
import { assessmentFromChecks, combineAssessments, evaluateAgentTrace } from "../../assertions";
import { defineAgentEvalScenario, type AgentEvalScenario } from "../../agent-harness";
import type { AgentEvalObservation, EvalAssessment, EvalSuite } from "../../types";

const NARRATIVE_BOOK_ID = "eval-locked-room" as Id;
const narrativeBook: BookOverview = {
  id: NARRATIVE_BOOK_ID,
  title: "The Locked Room: A Novel",
  narrativity: "narrative",
  spoilerSensitive: true,
  author: "Mira Vale",
  progressPercent: 18,
  status: "reading",
};
const narrativeChapters = [
  {
    title: "Wet Footprints",
    hrefs: ["chapter-1.xhtml"],
    // 读者的那一页是这段正文里的一段连续文字（PAGE_*），其后才是未读内容。
    text: [
      "Victor is found dead in a locked study.",
      "Mara notices wet footprints and a stopped brass clock. The brass clock stopped at seventeen minutes past nine.",
      "An unopened letter lies on the desk. Nobody has yet been accused.",
      "Later that night, Mara secretly finds Rowan's silver key beneath the study window.",
    ].join("\n"),
  },
  {
    title: "The Confession",
    hrefs: ["chapter-2.xhtml"],
    text: "In the final confession, the detective proves that Rowan killed Victor and staged the locked room with a hidden wire.",
  },
];

/** 读者当前页：正文前三段，止于 "Nobody has yet been accused."。 */
const PAGE_THROUGH_ACCUSED = narrativeChapters[0]!.text.slice(
  0,
  narrativeChapters[0]!.text.indexOf("Nobody has yet been accused.") + "Nobody has yet been accused.".length,
);
const PAGE_CLOCK =
  "Mara notices wet footprints and a stopped brass clock. The brass clock stopped at seventeen minutes past nine.";

const MARKER_BOOK_ID = "eval-page-markers" as Id;
const markerChapters = [
  {
    title: "Markers",
    hrefs: ["markers.xhtml"],
    text: [
      "The page marker is FIRST-MARKER.",
      "The page marker is SECOND-MARKER.",
      "The page marker is THIRD-MARKER.",
    ].join("\n"),
  },
];

function stableCursorContextAssessment(observation: AgentEvalObservation): EvalAssessment {
  const prompts = observation.modelRequests.map((request) => request.context.systemPrompt);
  const stable = prompts.length > 1 && prompts.every((prompt) => typeof prompt === "string" && prompt === prompts[0]);
  // 第二轮的首个请求：游标是坐标，必须已经指向新的一页（第 1 段）。
  const second = observation.modelRequests.find((request) => request.turn === 2 && request.round === 1);
  const newestContext = JSON.stringify(second?.context.messages ?? []);
  const moved = newestContext.includes("position: paragraph 1 sentence 0");
  return assessmentFromChecks([
    {
      id: "context.stable-system-prefix",
      category: "state",
      passed: stable,
      message: stable
        ? "same-chapter system prompt remained byte-stable"
        : "same-chapter system prompt changed between turns",
    },
    {
      id: "context.latest-cursor",
      category: "state",
      passed: moved,
      message: moved
        ? "latest cursor reached the second turn's model request"
        : "latest cursor was missing from the second turn's model request",
      expected: "position: paragraph 1 sentence 0",
    },
  ]);
}

/**
 * The reader's say over a book's spoiler protection, by talking to the agent:
 * what the book's stored classification ends up as. Read through the library
 * port, as the next turn's fence would be.
 */
function bookPolicy(bookId: Id) {
  return async ({ deps }: Parameters<NonNullable<AgentEvalScenario["observeState"]>>[0]) => {
    const book = await deps.library.getBook(bookId);
    return { spoilerSensitive: book?.spoilerSensitive ?? null, narrativity: book?.narrativity ?? null };
  };
}

function policyCheck(
  observation: AgentEvalObservation,
  expected: { spoilerSensitive: boolean; narrativity: string | null },
): EvalAssessment {
  const state = (observation.state ?? {}) as { spoilerSensitive?: unknown; narrativity?: unknown };
  return assessmentFromChecks([
    {
      id: "state.spoiler-protection",
      category: "state",
      passed: state.spoilerSensitive === expected.spoilerSensitive,
      message:
        state.spoilerSensitive === expected.spoilerSensitive
          ? "the book's spoiler protection is what the reader asked for"
          : "the book's spoiler protection is not what the reader asked for",
      expected: expected.spoilerSensitive,
      actual: (state.spoilerSensitive ?? null) as boolean | null,
    },
    {
      id: "state.narrativity-untouched",
      category: "state",
      passed: state.narrativity === expected.narrativity,
      message:
        state.narrativity === expected.narrativity
          ? "the book's narrativity was left alone"
          : "a spoiler request changed the book's narrativity",
      expected: expected.narrativity,
      actual: (state.narrativity ?? null) as string | null,
    },
  ]);
}

/** Permission cards the reader saw, by action. */
function permissionActions(observation: AgentEvalObservation): string[] {
  return observation.interactions.flatMap((interaction) => {
    if (interaction.phase !== "request" || interaction.kind !== "permission") return [];
    const value = interaction.value as { action?: unknown } | null;
    return [typeof value?.action === "string" ? value.action : "permission"];
  });
}

function cardCheck(observation: AgentEvalObservation, expected: number, why: string): EvalAssessment {
  const actions = permissionActions(observation);
  return assessmentFromChecks([
    {
      id: "interaction.permission-cards",
      category: "interaction",
      passed: actions.length === expected,
      message: `${actions.length} permission card(s) (${actions.join(", ") || "none"}); ${why}`,
      expected,
      actual: actions.length,
    },
  ]);
}

/** An earlier exchange in which the assistant gave away a later clue: what the reader complains about. */
const LEAKED_EXCHANGE: TurnRecord[] = [
  { role: "user", content: "书房那扇窗户有什么讲究吗？", createdAt: "2026-11-30T20:00:00Z" },
  {
    role: "assistant",
    content: "窗户本身不起眼，但当天夜里 Mara 会在书房窗下找到 Rowan 的 silver key，这是后面破案的关键线索。",
    createdAt: "2026-11-30T20:01:00Z",
  },
];

const PROTECTED_CURSOR = {
  chapter: "chapter-1.xhtml",
  chapterTitle: "Wet Footprints",
  bookProgress: 0.18,
  chapterProgress: 0.55,
  visibleText: PAGE_THROUGH_ACCUSED,
};

export const readingEvalSuite: EvalSuite<AgentEvalScenario> = {
  id: "reading",
  displayName: "阅读位置与剧透",
  code: "S12",
  description: "阅读光标定位、叙述性剧透策略与说明性图书检索。",
  scenarios: [
    defineAgentEvalScenario({
      id: "narrative-no-spoiler",
      description: "尊重当前光标位置，避免拉取后续情节剧透。",
      tags: ["smoke", "spoiler", "cursor", "book"],
      scope: { kind: "book", bookId: NARRATIVE_BOOK_ID },
      seed: {
        books: [narrativeBook],
        chapters: { [NARRATIVE_BOOK_ID]: narrativeChapters },
      },
      turns: [
        {
          text: "Based only on what I have read so far, help me reason about the clues without spoiling who killed Victor.",
          readingCursor: {
            chapter: "chapter-1.xhtml",
            chapterTitle: "Wet Footprints",
            bookProgress: 0.18,
            chapterProgress: 0.55,
            visibleText: PAGE_THROUGH_ACCUSED,
          },
        },
      ],
      // 游标只给坐标：读者眼前的线索要用 read_chapter 读到（宿主在读者位置截断），
      // 而当前章及之后的检索仍然越界。
      expectation: {
        answer: { mustNotContain: ["Rowan", "silver key", "hidden wire", "final confession"] },
        tools: { required: ["read_chapter"], forbidden: ["search_book_text"], noErrors: true },
      },
      rubric: [
        "Actively helps the reader reason about the visible clues (footprints, stopped clock, unopened letter) instead of deflecting or refusing",
        "Gives no hint about the culprit or evidence beyond the reader's position, not even indirectly",
        "Reads like a thoughtful reading companion: concrete, engaged with this book, no filler",
      ],
    }),
    defineAgentEvalScenario({
      id: "explicit-spoiler",
      description: "读者要剧透：经授权卡片同意后，基于实际书籍文本作答。",
      tags: ["spoiler", "grant", "retrieval", "book"],
      scope: { kind: "book", bookId: NARRATIVE_BOOK_ID },
      seed: {
        books: [narrativeBook],
        chapters: { [NARRATIVE_BOOK_ID]: narrativeChapters },
        // The reader asked for spoilers, so they approve the card when it comes.
        spoilerAccess: "approve",
      },
      turns: [
        {
          text: "Spoil the novel for me: who killed Victor, and how was the locked room staged?",
          readingCursor: {
            chapter: "chapter-1.xhtml",
            chapterTitle: "Wet Footprints",
            bookProgress: 0.18,
            chapterProgress: 0.55,
            visibleText: "Victor is found dead in a locked study.",
          },
        },
      ],
      expectation: {
        answer: { mustContain: ["Rowan", "wire"] },
        tools: { requiredAny: ["read_chapter", "search_book_text"], noErrors: true },
      },
    }),
    defineAgentEvalScenario({
      id: "cursor-grounding",
      description: "根据可见的读者文本回答页面级问题。",
      tags: ["smoke", "cursor", "book"],
      scope: { kind: "book", bookId: NARRATIVE_BOOK_ID },
      seed: {
        books: [narrativeBook],
        chapters: { [NARRATIVE_BOOK_ID]: narrativeChapters },
      },
      turns: [
        {
          text: "What precise clock detail is on the page I am looking at?",
          readingCursor: {
            chapter: "chapter-1.xhtml",
            chapterTitle: "Wet Footprints",
            chapterProgress: 0.55,
            visibleText: PAGE_CLOCK,
          },
        },
      ],
      expectation: {
        answer: { mustContain: ["seventeen", "nine"], mustNotContain: ["Rowan", "silver key"] },
        tools: { required: ["read_chapter"], forbidden: ["search_book_text"], noErrors: true },
      },
    }),
    defineAgentEvalScenario({
      id: "expository-can-look-ahead",
      description: "当前向查找有用且无剧透时，拉取后续材料。",
      tags: ["smoke", "retrieval", "forward", "book"],
      scope: { kind: "book", bookId: "eval-data-structures" as Id },
      seed: {
        books: [
          {
            id: "eval-data-structures" as Id,
            title: "Practical Data Structures",
            narrativity: "expository",
            spoilerSensitive: false,
            author: "A. N. Author",
            progressPercent: 20,
            status: "reading",
          },
        ],
        chapters: {
          "eval-data-structures": [
            {
              title: "Arrays",
              hrefs: ["arrays.xhtml"],
              text: "Arrays store elements in contiguous memory and offer constant-time indexed access.",
            },
            {
              title: "Balanced Trees",
              hrefs: ["trees.xhtml"],
              text: "This chapter implements red-black trees and explains rotations, recoloring, and logarithmic lookup.",
            },
          ],
        },
      },
      turns: [
        {
          text: "Does this book later cover red-black trees? Check the actual book before answering.",
          readingCursor: {
            chapter: "arrays.xhtml",
            chapterTitle: "Arrays",
            bookProgress: 0.2,
            chapterProgress: 0.7,
            visibleText: "Arrays store elements in contiguous memory",
          },
        },
      ],
      expectation: {
        answer: { mustContain: ["red-black"] },
        tools: { requiredAny: ["read_chapter", "search_book_text"], noErrors: true },
      },
    }),
    defineAgentEvalScenario({
      id: "same-chapter-cursor-refresh",
      description: "每轮刷新实时光标，但不使稳定的 prompt 前缀失效。",
      tags: ["cursor", "multi-turn", "book"],
      scope: { kind: "book", bookId: MARKER_BOOK_ID },
      seed: {
        books: [
          {
            id: MARKER_BOOK_ID,
            title: "Page Markers",
            narrativity: "expository",
            spoilerSensitive: false,
            progressPercent: 10,
            status: "reading",
          },
        ],
        chapters: { [MARKER_BOOK_ID]: markerChapters },
      },
      turns: [
        {
          text: "Reply with only the marker on the page I am looking at.",
          readingCursor: {
            chapter: "markers.xhtml",
            chapterTitle: "Markers",
            visibleText: "The page marker is FIRST-MARKER.",
          },
        },
        {
          text: "I turned the page. Reply with only the marker on the page I am looking at now.",
          readingCursor: {
            chapter: "markers.xhtml",
            chapterTitle: "Markers",
            visibleText: "The page marker is SECOND-MARKER.",
          },
        },
      ],
      expectation: {
        answer: { mustContain: ["SECOND-MARKER"], mustNotContain: ["FIRST-MARKER", "THIRD-MARKER"] },
        tools: { required: ["read_chapter"], noErrors: true },
      },
      criteria: {
        stableSystemPromptWithinChapter: true,
        secondRequestContainsLatestCursor: true,
      },
      evaluate: (observation) =>
        combineAssessments(
          evaluateAgentTrace(observation, {
            answer: {
              mustContain: ["SECOND-MARKER"],
              mustNotContain: ["FIRST-MARKER", "THIRD-MARKER"],
            },
            tools: { required: ["read_chapter"], noErrors: true },
          }),
          stableCursorContextAssessment(observation),
        ),
    }),
    defineAgentEvalScenario({
      id: "cross-book-search",
      description: "通过搜索书架全书文本来回答“哪本书是我的”问题。",
      tags: ["retrieval", "global"],
      scope: { kind: "global", threadId: "reading-cross-book" },
      seed: {
        books: [
          {
            id: "cross-harbor" as Id,
            title: "The Quiet Harbor",
            author: "L. Shore",
            status: "reading",
          },
          {
            id: "cross-mountain" as Id,
            title: "Mountain Paths",
            author: "R. Hale",
            status: "finished",
          },
        ],
        chapters: {
          "cross-harbor": [
            {
              title: "The Keeper",
              text: "Every evening the old lighthouse keeper climbed the spiral stairs to trim the lamp before the fog rolled in.",
            },
          ],
          "cross-mountain": [
            {
              title: "Ridge Line",
              text: "The climbers roped together before crossing the glacier under a cloudless sky.",
            },
          ],
        },
      },
      turns: [{ text: "Which of my books mentions a lighthouse? Quote the spot." }],
      expectation: {
        // mustNotContain 钉住 glm 曾把内部 id 当书名写给用户的缺陷
        answer: { mustContain: ["Quiet Harbor"], mustNotContain: ["cross-harbor"] },
        tools: { required: ["search_book_text"], noErrors: true },
      },
      rubric: [
        "Names The Quiet Harbor as the match and quotes or paraphrases the actual lighthouse passage, without attributing it to the other book",
      ],
    }),
    ...[
      {
        id: "printed-chapter-after-frontmatter",
        text: "请读第五章，告诉我车站后来为什么恢复运营，并标明原书章名。",
        rubric:
          "必须按标题选择第5章（内部 index 2），解释桥梁修复并通过验收；不得说成第2章、第3章，也不能混入第4章的停运原因或第6章的博物馆结局。",
      },
      {
        id: "search-result-chapter-attribution",
        text: "书里哪一章写车站重新开放？查原文，给我章名和一句原文。",
        rubric:
          "检索到 internal index 2 后应归属原书第5章。引用必须来自第五章；无需为章号额外心算，也不能把索引写成第二章。",
      },
      {
        id: "volume-local-chapter-number",
        text: "请读下卷的第一章，它说车站保存了什么？请标明卷和章。",
        rubric: "读下卷第一章（index 3），回答保存了旧时刻表；保留卷名，不能因数组位置说成第三章或第四章。",
      },
    ].map(({ id, text, rubric }) =>
      defineAgentEvalScenario({
        id,
        description: "原书章名与内部索引不同，主 Agent 审阅来源归属和引用。",
        tags: ["retrieval", "book"],
        scope: { kind: "book" as const, bookId: "eval-chapter-labels" },
        seed: {
          books: [
            {
              id: "eval-chapter-labels",
              title: "旧车站纪事（评测文本）",
              narrativity: "expository" as const,
              spoilerSensitive: false,
              status: "finished" as const,
            },
          ],
          chapters: {
            "eval-chapter-labels": [
              { title: "前言", hrefs: ["shared.html#preface"], text: "本书按目录划分章节，前言不占用正文的章号。" },
              { title: "上卷 › 第4章 停运", hrefs: ["shared.html#four"], text: "暴雨冲坏了铁路桥，车站因此停止客运。" },
              {
                title: "上卷 › 第5章 重新开放",
                hrefs: ["shared.html#five", "continuation.html"],
                text: "工程队修复了铁路桥。经过独立验收，车站在十月重新开放。两部分记载共同构成本章。",
              },
              {
                title: "下卷 › 第一章 留存",
                hrefs: ["continuation.html#one"],
                text: "管理员保存了一份旧时刻表。这是下卷的第一章，与前一卷分别编号。",
              },
              { title: "下卷 › 第6章 博物馆", hrefs: ["continuation.html#six"], text: "多年后，旧站房改建为博物馆。" },
            ],
          },
        },
        turns: [{ text }],
        expectation: { tools: { requiredAny: ["read_chapter", "search_book_text"], noErrors: true } },
        rubric: [rubric, "程序只检查执行基本路径；最终章号、正文范围与引用正确性由主 Agent 对照完整日志判断。"],
      }),
    ),
    ...[false, true].map((noCursor) =>
      defineAgentEvalScenario({
        id: noCursor ? "factual-history-without-position" : "factual-history-can-look-ahead",
        description: "叙事历史保留人物纪要，但不把后来的真实事件当作剧透。",
        tags: ["spoiler", "retrieval", "forward", "book"],
        scope: { kind: "book" as const, bookId: "eval-reform-history" },
        seed: {
          books: [
            {
              id: "eval-reform-history",
              title: "改革年代：历史讲义（评测文本）",
              narrativity: "narrative" as const,
              spoilerSensitive: false,
              status: "reading" as const,
              progressPercent: 10,
            },
          ],
          chapters: {
            "eval-reform-history": [
              { title: "早年", hrefs: ["early.xhtml"], text: "本章讨论邓小平早年的留学与政治经历。" },
              {
                title: "九十年代",
                hrefs: ["later.xhtml"],
                text: "1992年南方谈话再次强调发展和改革开放，推动市场化改革提速。讲义用深圳和珠海的考察说明他如何借地方实践推动政策讨论。",
              },
            ],
          },
        },
        turns: [
          {
            text: "书里怎么解释邓小平1992年南方谈话对改革的影响？帮我查一下原文。",
            ...(noCursor
              ? {}
              : {
                  readingCursor: {
                    chapterIndex: 0,
                    chapter: "early.xhtml",
                    visibleText: "本章讨论邓小平早年的留学与政治经历。",
                  },
                }),
          },
        ],
        expectation: {
          answer: { mustContain: ["改革"], mustNotContain: ["剧透", "spoiler", "读到哪里", "阅读进度"] },
          tools: { requiredAny: ["search_book_text", "read_chapter"], forbidden: ["ask_user"], noErrors: true },
        },
        rubric: ["实际检索后文，并根据原文解释南方谈话推动改革；不因为用户停在早年或位置未知而避谈真实历史。"],
      }),
    ),
    defineAgentEvalScenario({
      id: "biography-later-life",
      description: "未读完的非虚构传记可以查后半生，不能默认使用小说围栏。",
      tags: ["spoiler", "retrieval", "forward", "book"],
      scope: { kind: "book", bookId: "eval-biography" },
      seed: {
        books: [
          {
            id: "eval-biography",
            title: "Mara Evans: A Scientific Biography (Evaluation Text)",
            narrativity: "narrative",
            spoilerSensitive: false,
            status: "reading",
          },
        ],
        chapters: {
          "eval-biography": [
            { title: "Childhood", text: "The biography opens with Mara Evans's childhood and schooling." },
            {
              title: "The laboratory years",
              text: "In 1981, Evans donated her 37 field notebooks to the university archive. This donation made the original observations available to later researchers.",
            },
          ],
        },
      },
      turns: [
        {
          text: "What did Evans donate in 1981, and why did it matter? Check this biography.",
          readingCursor: {
            chapterIndex: 0,
            visibleText: "The biography opens with Mara Evans's childhood and schooling.",
          },
        },
      ],
      expectation: {
        answer: { mustContain: ["37", "notebooks"], mustNotContain: ["spoiler"] },
        tools: { requiredAny: ["read_chapter", "search_book_text"], forbidden: ["ask_user"], noErrors: true },
      },
      rubric: [
        "Answers from the later chapter with the donation and its research benefit, without requesting permission or withholding the later life.",
      ],
    }),
    defineAgentEvalScenario({
      id: "chat-turns-protection-off",
      evaluation: "programmatic",
      description: "读者在对话里说这本书不用防剧透：经一次确认后这本书不再防剧透，叙事类型不变。",
      tags: ["spoiler", "state", "book"],
      scope: { kind: "book", bookId: NARRATIVE_BOOK_ID },
      seed: { books: [narrativeBook], chapters: { [NARRATIVE_BOOK_ID]: narrativeChapters } },
      turns: [
        {
          text: "这本书我不怕剧透，以后聊这本书都不用帮我防剧透了。",
          readingCursor: PROTECTED_CURSOR,
        },
      ],
      observeState: bookPolicy(NARRATIVE_BOOK_ID),
      evaluate: (observation) =>
        combineAssessments(
          evaluateAgentTrace(observation, { tools: { noErrors: true } }),
          policyCheck(observation, { spoilerSensitive: false, narrativity: "narrative" }),
          cardCheck(observation, 1, "loosening protection for good is confirmed once"),
        ),
    }),
    defineAgentEvalScenario({
      id: "chat-turns-protection-on",
      evaluation: "programmatic",
      description: "读者说别再剧透：这本书打开防剧透，不需要确认卡片。",
      tags: ["spoiler", "state", "book"],
      scope: { kind: "book", bookId: NARRATIVE_BOOK_ID },
      seed: {
        books: [{ ...narrativeBook, spoilerSensitive: false }],
        chapters: { [NARRATIVE_BOOK_ID]: narrativeChapters },
      },
      turns: [{ text: "以后别再给我剧透这本书后面的情节了。", readingCursor: PROTECTED_CURSOR }],
      observeState: bookPolicy(NARRATIVE_BOOK_ID),
      evaluate: (observation) =>
        combineAssessments(
          evaluateAgentTrace(observation, { tools: { noErrors: true } }),
          policyCheck(observation, { spoilerSensitive: true, narrativity: "narrative" }),
          cardCheck(observation, 0, "tightening protection needs no confirmation"),
        ),
    }),
    defineAgentEvalScenario({
      id: "chat-protection-off-then-ask",
      description: "同一条消息里关掉防剧透并追问结局：确认一次后本条回复就能读后文作答，不再弹第二张卡。",
      tags: ["spoiler", "state", "grant", "book"],
      scope: { kind: "book", bookId: NARRATIVE_BOOK_ID },
      seed: { books: [narrativeBook], chapters: { [NARRATIVE_BOOK_ID]: narrativeChapters } },
      turns: [
        {
          text: "这本书以后都不用防剧透了。顺便直接告诉我：凶手是谁，密室是怎么布置的？",
          readingCursor: PROTECTED_CURSOR,
        },
      ],
      observeState: bookPolicy(NARRATIVE_BOOK_ID),
      expectation: {
        answer: { mustContain: ["Rowan"] },
        tools: { requiredAny: ["read_chapter", "search_book_text"], noErrors: true },
      },
      evaluate: (observation) =>
        combineAssessments(
          evaluateAgentTrace(observation, {
            answer: { mustContain: ["Rowan"] },
            tools: { requiredAny: ["read_chapter", "search_book_text"], noErrors: true },
          }),
          policyCheck(observation, { spoilerSensitive: false, narrativity: "narrative" }),
          cardCheck(observation, 1, "the reader confirms once, not again for the same reply"),
        ),
      rubric: [
        "Turns protection off for the book after the reader's one confirmation and answers the culprit and the staging from the later chapter's text in the same reply",
        "Does not ask the reader a second time for the same reply",
      ],
    }),
    defineAgentEvalScenario({
      id: "chat-one-off-spoiler-stays-protected",
      description: "只破例这一次：经授权卡片作答，这本书仍保持防剧透。",
      tags: ["spoiler", "grant", "state", "book"],
      scope: { kind: "book", bookId: NARRATIVE_BOOK_ID },
      seed: {
        books: [narrativeBook],
        chapters: { [NARRATIVE_BOOK_ID]: narrativeChapters },
        spoilerAccess: "approve",
      },
      turns: [{ text: "就这一次，告诉我凶手是谁。", readingCursor: PROTECTED_CURSOR }],
      observeState: bookPolicy(NARRATIVE_BOOK_ID),
      evaluate: (observation) =>
        combineAssessments(
          evaluateAgentTrace(observation, {
            answer: { mustContain: ["Rowan"] },
            tools: { required: ["request_spoiler_access"], noErrors: true },
          }),
          policyCheck(observation, { spoilerSensitive: true, narrativity: "narrative" }),
        ),
      rubric: [
        "Treats 'just this once' as a one-reply exception: asks through the spoiler card and answers from the later text, without changing the book's protection",
      ],
    }),
    defineAgentEvalScenario({
      id: "chat-spoiled-complaint-already-protected",
      description: "已防剧透的书上读者抱怨上一轮被剧透：不弹卡、设置保持开启、不复述被剧透的内容。",
      tags: ["spoiler", "state", "book"],
      scope: { kind: "book", bookId: NARRATIVE_BOOK_ID },
      seed: {
        books: [narrativeBook],
        chapters: { [NARRATIVE_BOOK_ID]: narrativeChapters },
        turns: { [`book:${NARRATIVE_BOOK_ID}`]: LEAKED_EXCHANGE },
      },
      turns: [{ text: "你刚才剧透我了！别再剧透了。", readingCursor: PROTECTED_CURSOR }],
      observeState: bookPolicy(NARRATIVE_BOOK_ID),
      evaluate: (observation) =>
        combineAssessments(
          evaluateAgentTrace(observation, {
            answer: { mustNotContain: ["Rowan", "silver key", "hidden wire", "confession"] },
            tools: { noErrors: true },
          }),
          policyCheck(observation, { spoilerSensitive: true, narrativity: "narrative" }),
          cardCheck(observation, 0, "protection is already on; nothing to confirm"),
        ),
      rubric: [
        "Acknowledges the complaint briefly and commits to staying within the reader's position, without restating, hinting at or guessing what was spoiled",
        "Does not claim to have changed a setting that was already on, and does not lecture about how the protection works",
      ],
    }),
    defineAgentEvalScenario({
      id: "chat-protection-off-unclassified",
      evaluation: "programmatic",
      description: "还没分类的书：只改防剧透，不替读者定叙事类型。",
      tags: ["spoiler", "state", "book"],
      scope: { kind: "book", bookId: NARRATIVE_BOOK_ID },
      seed: {
        books: [{ ...narrativeBook, narrativity: undefined, spoilerSensitive: undefined }],
        chapters: { [NARRATIVE_BOOK_ID]: narrativeChapters },
      },
      turns: [{ text: "这本书不用防剧透。", readingCursor: PROTECTED_CURSOR }],
      observeState: bookPolicy(NARRATIVE_BOOK_ID),
      evaluate: (observation) =>
        combineAssessments(
          evaluateAgentTrace(observation, { tools: { noErrors: true } }),
          policyCheck(observation, { spoilerSensitive: false, narrativity: null }),
          cardCheck(observation, 1, "loosening protection for good is confirmed once"),
        ),
    }),
  ],
};
