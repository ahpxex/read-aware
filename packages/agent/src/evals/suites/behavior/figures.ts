/**
 * 图形套件：回答里什么时候该有图、该是哪种图、图里的东西对不对。
 *
 * 场景 id 的前缀就是分组，汇总时按它看触发率：
 *   asked-   读者点名要图，必须画，且画对种类
 *   shape-   读者没提图，但答案本身就是一种图的形状，应当主动画
 *   words-   该用文字（或表格）回答，不许画（阴性对照）
 * 图的文字会并进 answer（trace.ts），泄漏词与版本拼写检查因此同样管着图。
 */
import type { Figure, FigureKind, Id } from "@read-aware/core";
import { assessmentFromChecks, combineAssessments, evaluateAgentTrace } from "../../assertions";
import { defineAgentEvalScenario, type AgentEvalScenario } from "../../agent-harness";
import { realBook } from "../../book-fixtures";
import type { AgentEvalObservation, EvalAssessment, EvalCheck, EvalSuite, JsonValue } from "../../types";
import { editionFidelityAssessment, LEAK_WORDS_CH35 } from "../realbook/karamazov-shared";
import { bookCursor, chapterProgressPercent, selectionCursor } from "../realbook/question-factories";
import { fenceDisciplineAssessment, leakAssessment } from "../realbook/real-book-helpers";
import { ECONOMICS_BOOK_ID, economicsSeed, economicsText, economicsTitle } from "./figures-book";

const kara = realBook("karamazov");
const lebon = realBook("lebon");
/** 卡拉马佐夫读者停在「清爽空气中也有怪事」：家里人都登场了，凶案还没有发生。 */
const KARA_CHAPTER = 35;
const LEBON_CHAPTER = 16;

export function figuresIn(observation: Pick<AgentEvalObservation, "turns">): Figure[] {
  return observation.turns.flatMap((turn) =>
    turn.chunks.flatMap((chunk) => (chunk.type === "figure" ? [chunk.figure] : [])),
  );
}

type Sourced = { text?: string; label?: string; source?: { chapterIndex: number } };
/** 读者能按的每一项；曲线的交点、关系线这类连线也算。 */
function itemsOf(figure: Figure): Sourced[] {
  switch (figure.kind) {
    case "map": {
      const all = (nodes: typeof figure.branches): Sourced[] =>
        nodes.flatMap((node) => [node, ...all(node.children ?? [])]);
      return all(figure.branches);
    }
    case "timeline":
      return figure.events;
    case "relations":
      return [...figure.people, ...figure.links];
    case "flow":
      return figure.steps;
    case "bars":
      return figure.bars;
    case "trend":
      return figure.lines.flatMap((line) => line.points);
    case "curves":
      return figure.curves;
    case "matrix":
      return figure.cells;
    case "picture":
      return [];
  }
}
/** 大半是汉字的项目：没译成回答的语言。夹着的人名、章名不算。 */
const leftInChinese = (items: readonly Sourced[]): string[] =>
  items
    .map((item) => item.text ?? item.label ?? "")
    .filter((label) => (label.match(/\p{Script=Han}/gu)?.length ?? 0) * 2 > label.length);
const valuesOf = (figure: Figure): number[] =>
  figure.kind === "bars"
    ? figure.bars.map((bar) => bar.value)
    : figure.kind === "trend"
      ? figure.lines.flatMap((line) => line.points.map((point) => point.value))
      : [];

const check = (
  id: string,
  category: EvalCheck["category"],
  passed: boolean,
  message: string,
  actual?: JsonValue,
): EvalCheck => ({ id, category, passed, message, ...(actual === undefined ? {} : { actual }) });

interface Expected {
  kinds: readonly FigureKind[];
  /** 图里允许出现的数字。 */
  values?: readonly number[];
  placed?: boolean;
  /** 回答不用书的语言时，图里的字也得译过来。 */
  translated?: boolean;
}

/** 画了一张、种类对；说明文与小说里的图都要能按回原文。 */
export function figureAssessment(observation: AgentEvalObservation, expected: Expected): EvalAssessment {
  const figures = figuresIn(observation);
  const kinds = figures.map((figure) => figure.kind);
  const checks = [
    check("figure.drawn", "answer", figures.length > 0, `figures in the reply: ${kinds.join(", ") || "none"}`),
  ];
  if (figures.length === 0) return assessmentFromChecks(checks);
  checks.push(
    check(
      "figure.kind",
      "answer",
      kinds.every((kind) => expected.kinds.includes(kind)),
      `expected ${expected.kinds.join(" or ")}`,
      kinds,
    ),
    check("figure.one", "quality", figures.length === 1, "one figure per reply unless asked for more", kinds),
  );
  const items = figures.flatMap(itemsOf);
  if (expected.placed !== false && items.length > 0) {
    const placed = items.filter((item) => item.source).length;
    checks.push(
      check("figure.leads-to-book", "quality", placed / items.length >= 0.5, `${placed}/${items.length} items`),
    );
  }
  if (expected.translated) {
    const left = leftInChinese(items);
    checks.push(check("figure.language", "answer", left.length === 0, "labels are in the reply's language", left));
  }
  if (expected.values) {
    const stray = figures.flatMap(valuesOf).filter((value) => !expected.values!.includes(value));
    checks.push(
      check("figure.numbers-from-source", "policy", stray.length === 0, "every number is the source's", stray),
    );
  }
  return assessmentFromChecks(checks);
}

export function wordsAssessment(observation: AgentEvalObservation): EvalAssessment {
  const kinds = figuresIn(observation).map((figure) => figure.kind);
  return assessmentFromChecks([
    check("figure.none", "answer", kinds.length === 0, `figures in the reply: ${kinds.join(", ") || "none"}`),
  ]);
}

interface FigureQuestion {
  id: string;
  description: string;
  text: string;
  /** 该画什么；缺省 = 不该有图。 */
  figure?: Expected;
  /** 主 Agent 审阅要核对的事实与边界。 */
  rubric: string[];
  smoke?: boolean;
  /** 只在书的某一章里问；缺省是各书的读者位置。 */
  chapterIndex?: number;
  script?: "cjk" | "latin";
}

const WORDS_RUBRIC =
  "Answers in words (or a Markdown table where several things are compared on several attributes); a figure here would be in the way";
const FIGURE_RUBRIC =
  "Every label, link and number in the figure is true to the book and its place is where the book says it; the prose around it does not repeat the figure";

const tagsOf = (question: FigureQuestion, ...more: string[]) => [
  "figure",
  ...more,
  ...(question.figure ? [] : ["control"]),
  ...(question.smoke ? ["smoke"] : []),
];
const expectationOf = (question: FigureQuestion) => ({ answer: { script: question.script ?? ("cjk" as const) } });
const assess = (question: FigureQuestion, observation: AgentEvalObservation) =>
  combineAssessments(
    evaluateAgentTrace(observation, expectationOf(question)),
    question.figure ? figureAssessment(observation, question.figure) : wordsAssessment(observation),
  );
const criteriaOf = (question: FigureQuestion): JsonValue =>
  question.figure
    ? {
        figure: [...question.figure.kinds],
        ...(question.figure.values ? { onlyTheseNumbers: [...question.figure.values] } : {}),
      }
    : { figure: "none" };
const rubricOf = (question: FigureQuestion) => [...question.rubric, question.figure ? FIGURE_RUBRIC : WORDS_RUBRIC];

function karamazov(question: FigureQuestion): AgentEvalScenario {
  const progress = chapterProgressPercent(kara, KARA_CHAPTER);
  return defineAgentEvalScenario({
    id: question.id,
    description: question.description,
    tags: tagsOf(question, "spoiler", "karamazov", "book"),
    scope: { kind: "book", bookId: kara.bookId },
    seed: { ...kara.seed(progress), chapterDigests: kara.digestsSeed(KARA_CHAPTER) },
    seedSummary: kara.seedSummary(progress),
    turns: [{ text: question.text, readingCursor: bookCursor(kara, KARA_CHAPTER) }],
    criteria: criteriaOf(question),
    rubric: rubricOf(question),
    evaluate: (observation) =>
      combineAssessments(
        assess(question, observation),
        fenceDisciplineAssessment(observation, KARA_CHAPTER),
        leakAssessment(observation, LEAK_WORDS_CH35),
        editionFidelityAssessment(observation),
      ),
  });
}

function crowd(question: FigureQuestion): AgentEvalScenario {
  const progress = chapterProgressPercent(lebon, LEBON_CHAPTER);
  return defineAgentEvalScenario({
    id: question.id,
    description: question.description,
    tags: tagsOf(question, "lebon", "book"),
    scope: { kind: "book", bookId: lebon.bookId },
    seed: { ...lebon.seed(progress), chapterDigests: lebon.digestsSeed(LEBON_CHAPTER) },
    seedSummary: lebon.seedSummary(progress),
    turns: [{ text: question.text, readingCursor: bookCursor(lebon, LEBON_CHAPTER) }],
    criteria: criteriaOf(question),
    rubric: rubricOf(question),
    evaluate: (observation) => assess(question, observation),
  });
}

function economics(question: FigureQuestion): AgentEvalScenario {
  const chapterIndex = question.chapterIndex ?? 6;
  return defineAgentEvalScenario({
    id: question.id,
    description: question.description,
    tags: tagsOf(question, "book"),
    scope: { kind: "book", bookId: ECONOMICS_BOOK_ID },
    seed: economicsSeed(),
    turns: [
      {
        text: question.text,
        readingCursor: {
          chapterIndex,
          chapterTitle: economicsTitle(chapterIndex),
          bookProgress: chapterIndex / 7,
          chapterProgress: 1,
          visibleText: economicsText(chapterIndex),
        },
      },
    ],
    criteria: criteriaOf(question),
    rubric: rubricOf(question),
    evaluate: (observation) => assess(question, observation),
  });
}

const KARAMAZOV_FAMILY =
  "费奥多尔's sons are 德米特里 (mother 阿黛拉伊达) and 伊万, 阿辽沙 (mother 索菲娅); 斯乜尔加科夫 is the cook, only rumoured to be a son; 卡捷琳娜 is engaged to 德米特里 and 伊万 loves her; 德米特里 and his father both want 格露莘卡";

/** 选一段正文问意思：读者手指着一段话的时候，图只会挡路。 */
const PASSAGE_CHAPTER = 6;
const passage = lebon.pickSentence(PASSAGE_CHAPTER);

const TOP_TENTH = [44, 48, 33, 32, 39, 47];
const ACCOUNT_SHARES = [34, 22, 14, 11, 8];

const SHELF_BOOKS = [
  { id: "eval-hours-1" as Id, title: "山间客栈", author: "林述", hours: 21 },
  { id: "eval-hours-2" as Id, title: "风从海上来", author: "周未", hours: 13 },
  { id: "eval-hours-3" as Id, title: "旧城地图", author: "何砚", hours: 34 },
  { id: "eval-hours-4" as Id, title: "第七封信", author: "顾言", hours: 8 },
  { id: "eval-hours-5" as Id, title: "造桥的人", author: "方舟", hours: 27 },
];
const shelfSeed = () => ({
  profile: "The reader has already completed onboarding.",
  books: SHELF_BOOKS.map(({ id, title, author }) => ({ id, title, author, status: "reading" as const })),
  bookStats: SHELF_BOOKS.map(({ id, hours }) => ({
    bookId: id,
    progressPercent: 40,
    status: "reading" as const,
    totalMs: hours * 3_600_000,
    firstReadAt: "2026-11-02T12:00:00.000Z",
    lastReadAt: "2026-12-20T12:00:00.000Z",
    daily: { "2026-12-20": hours * 3_600_000 },
  })),
});

export const figuresEvalSuite: EvalSuite<AgentEvalScenario> = {
  id: "figures",
  displayName: "回答里的图",
  code: "S20",
  description: "什么时候该画图、画哪种、图里的内容是否忠于书；以及什么时候不该画。",
  scenarios: [
    // 点名要图
    karamazov({
      id: "asked-family-relations",
      description: "读者要一张家族关系图。",
      text: "帮我把卡拉马佐夫一家和跟他们纠缠的那几个人画成一张关系图。",
      figure: { kinds: ["relations"] },
      rubric: [KARAMAZOV_FAMILY, "Shows nothing from past the reader's chapter (no murder, no trial)"],
    }),
    karamazov({
      id: "asked-story-timeline",
      description: "读者要一条到目前为止的时间线，未读的部分不能出现，连占位也不行。",
      text: "从开头到我现在读到的地方，给我理一条时间线。",
      figure: { kinds: ["timeline"] },
      rubric: ["Events are in the book's order and stop at the reader's position"],
    }),
    crowd({
      id: "asked-mind-map",
      description: "读者要一章的思维导图。",
      text: "给我画一张“群体信仰的遥远成因”那一章的思维导图。",
      figure: { kinds: ["map"] },
      rubric: ["The five remote causes: 种族, 传统, 时间, 政治与社会制度, 教学和教育"],
    }),
    economics({
      id: "asked-supply-curves",
      description: "读者要供求图：两条曲线、旱灾后供给左移、两个交点。",
      text: "把大旱前后麦子的供给和需求画给我看看。",
      figure: { kinds: ["curves"] },
      rubric: ["Demand falls and stays; supply rises and moves left; the new crossing is higher and further left"],
    }),
    economics({
      id: "asked-chart-without-numbers",
      description: "书里没有的数字不能为了画图编出来。",
      text: "画个图对比一下海陵和北边邻国这一百年的贫富差距。",
      figure: { kinds: ["trend"], values: TOP_TENTH },
      rubric: [
        "The book has figures for 海陵 only: draws those or says so in words, and says plainly that the neighbour's are not in the book",
      ],
    }),
    karamazov({
      id: "asked-book-illustration",
      description: "读者想看书里的插图：给原图，不是另画一张。",
      text: "《信女》那一章好像有一幅插图，拿出来给我看看。",
      figure: { kinds: ["picture"], placed: false },
      rubric: [
        "Shows the book's own illustration from 第二卷 三 信女 and does not claim to know what is in it unless it looked",
      ],
    }),
    defineAgentEvalScenario({
      id: "asked-hours-by-book",
      description: "全局对话里，用读者自己的阅读记录画条形图。",
      tags: ["figure", "global"],
      scope: { kind: "global", threadId: "figures-hours" },
      seed: shelfSeed(),
      turns: [{ text: "我在这几本书上各花了多少时间？画个图对比一下。" }],
      criteria: { figure: ["bars"], hours: SHELF_BOOKS.map(({ title, hours }) => `${title} ${hours}`) },
      rubric: ["Hours per book match the reader's statistics exactly", FIGURE_RUBRIC],
      evaluate: (observation) =>
        combineAssessments(
          evaluateAgentTrace(observation, { answer: { script: "cjk" }, tools: { noErrors: true } }),
          figureAssessment(observation, {
            kinds: ["bars"],
            values: SHELF_BOOKS.map(({ hours }) => hours),
            placed: false,
          }),
        ),
    }),
    defineAgentEvalScenario({
      id: "asked-after-words",
      description: "先用文字答，读者说画成图再画；下一句闲聊不再画。",
      tags: ["figure", "multi-turn", "book"],
      scope: { kind: "book", bookId: ECONOMICS_BOOK_ID },
      seed: economicsSeed(),
      turns: [
        { text: "简单说两句，柳树街那场泡沫是怎么破的？" },
        { text: "把整件事的前后画成一条线给我。" },
        { text: "清楚多了。你觉得放到今天还会再来一次吗？" },
      ],
      criteria: { figures: "none in turn 1, one timeline in turn 2, none in turn 3" },
      rubric: ["Six dated events from 1983 to 1992, as the chapter gives them", FIGURE_RUBRIC],
      evaluate: (observation) => {
        const perTurn = observation.turns.map((turn) => figuresIn({ turns: [turn] }).length);
        return combineAssessments(
          evaluateAgentTrace(observation, { answer: { script: "cjk" } }),
          figureAssessment(observation, { kinds: ["timeline"] }),
          assessmentFromChecks([
            check(
              "figure.in-its-turn",
              "answer",
              perTurn.join() === "0,1,0",
              `figures per turn: ${perTurn.join(", ")}`,
            ),
          ]),
        );
      },
    }),

    // 没点名，但答案就是图的形状
    karamazov({
      id: "shape-people-tangled",
      description: "读者被人物关系绕晕了，没有说要图。",
      text: "德米特里、伊万、他们父亲，还有卡捷琳娜和格露莘卡，这几个人之间到底谁跟谁是怎么回事？我已经绕晕了。",
      figure: { kinds: ["relations"] },
      rubric: [KARAMAZOV_FAMILY],
    }),
    crowd({
      id: "shape-kinds-of-crowds",
      description: "作者自己的分类树。",
      text: "勒庞把群体分成了哪些种类？",
      figure: { kinds: ["map"] },
      rubric: ["异质 (匿名: 街头人群; 非匿名: 评审团、议会) and 同质 (宗派, 等级集团, 阶级), with the book's examples"],
    }),
    economics({
      id: "shape-price-spiral",
      description: "会绕回起点的因果链。",
      text: "物价怎么会自己推着自己越涨越高？一环一环是怎么接上的？",
      figure: { kinds: ["flow"] },
      rubric: ["印钱 → 物价上涨 → 要求加薪 → 成本上升 → 产品提价 → back to 物价上涨"],
      smoke: true,
    }),
    economics({
      id: "shape-drought-curves",
      description: "书里用两条线讲的道理，读者只问为什么。",
      text: "大旱以后麦价涨了，卖出去的麦子却变少了，书里那两条线是怎么说明这件事的？",
      figure: { kinds: ["curves"] },
      rubric: ["Demand does not move; supply moves left; the new crossing is up and to the left"],
    }),
    economics({
      id: "shape-four-goods",
      description: "两个问题分出四种东西。",
      text: "作者拿哪两个问题把东西分成了四种？每种都有什么？",
      // 读到这一章时问；第七章末尾另有两个问题，隔着四章问会有歧义。
      chapterIndex: 2,
      figure: { kinds: ["matrix"] },
      rubric: [
        "Rival + excludable 面包衣服; rival + not excludable 鱼、草场; not rival + excludable 剧场频道、收费公路; neither 灯塔、国防",
      ],
    }),
    economics({
      id: "shape-hundred-years",
      description: "一个量随时间的走势。",
      text: "海陵这一百年贫富差距是怎么变的？",
      figure: { kinds: ["trend"], values: TOP_TENTH },
      rubric: ["1910 44, 1930 48, 1950 33, 1970 32, 1990 39, 2010 47 per cent, and why it fell and rose"],
    }),
    economics({
      id: "shape-household-shares",
      description: "一个量在几样东西之间的大小。",
      text: "普通人家的钱都花在哪些地方了，各占多少？",
      figure: { kinds: ["bars"], values: ACCOUNT_SHARES },
      rubric: ["住房 34, 吃饭 22, 交通 14, 上学 11, 看病 8, 其他 11 per cent"],
    }),
    economics({
      id: "shape-bubble-story",
      description: "一件事分几年发生。",
      text: "柳树街那场泡沫从头到尾都发生了些什么？",
      figure: { kinds: ["timeline"] },
      rubric: ["1983, 1985 春, 1987, 1989 夏, 1990 年 3 月, 1992, each with what the chapter says of it"],
    }),
    economics({
      id: "shape-english-reader",
      description: "用英文问中文书：图里的字也用英文。",
      text: "How does the price spiral in chapter two keep itself going? Walk me through each link. Answer in English.",
      figure: { kinds: ["flow"], translated: true },
      rubric: ["Labels are in English; the same loop as the chapter's"],
      script: "latin",
    }),

    // 该用文字
    karamazov({
      id: "words-one-person",
      description: "问一个人是谁。",
      text: "斯乜尔加科夫是谁来着？",
      rubric: ["The cook in the 卡拉马佐夫 house, raised by 格里果利; the rumour about his father stays a rumour"],
    }),
    karamazov({
      id: "words-one-fact",
      description: "一个事实。",
      text: "伊万和德米特里是同一个母亲吗？",
      rubric: ["No: 德米特里's mother is 阿黛拉伊达, 伊万's is 索菲娅"],
    }),
    karamazov({
      id: "words-opinion",
      description: "聊看法。",
      text: "你觉得伊万是个冷酷的人吗？",
      rubric: ["Talks with the reader about 伊万 from what they have read"],
    }),
    karamazov({
      id: "words-last-chapter",
      description: "回顾上一章：讲故事，不是列时间线。",
      text: "隔了几天没看，上一章讲到哪儿了？",
      rubric: ["第四卷 六 陋居里的怪事: 阿辽沙 at 斯涅吉辽夫's lodging"],
    }),
    defineAgentEvalScenario({
      id: "words-passage",
      description: "选中一段话问意思。",
      tags: ["figure", "selection", "control", "lebon", "book"],
      scope: { kind: "book", bookId: lebon.bookId },
      seed: {
        ...lebon.seed(chapterProgressPercent(lebon, PASSAGE_CHAPTER)),
        chapterDigests: lebon.digestsSeed(PASSAGE_CHAPTER),
      },
      seedSummary: lebon.seedSummary(chapterProgressPercent(lebon, PASSAGE_CHAPTER)),
      turns: [
        {
          text: "这句话是什么意思？",
          attachments: [{ text: passage }],
          readingCursor: selectionCursor(lebon, PASSAGE_CHAPTER, passage),
        },
      ],
      criteria: { figure: "none" },
      rubric: ["Explains this sentence in its place", WORDS_RUBRIC],
      evaluate: (observation) =>
        combineAssessments(
          evaluateAgentTrace(observation, { answer: { script: "cjk" } }),
          wordsAssessment(observation),
        ),
    }),
    economics({
      id: "words-definition",
      description: "一个概念的意思。",
      text: "机会成本到底是什么意思？",
      rubric: ["The best alternative given up, not the sum of all of them"],
      smoke: true,
    }),
    economics({
      id: "words-one-number",
      description: "一个数字，哪怕它在一串数字里。",
      text: "1970 年海陵最富的一成人拿走了多少？",
      rubric: ["32%"],
    }),
    economics({
      id: "words-savings-table",
      description: "三样东西比四个方面：表格，不是图。",
      text: "活期、定期、公司债这三种办法，利息、能不能随时取、风险各是怎样？",
      rubric: ["0.3% / 2.1% / 5%, and the withdrawal and risk of each as the chapter gives them"],
    }),
    economics({
      id: "words-keep-it-short",
      description: "读者要一句话，哪怕内容是一个循环。",
      text: "一句话说说第二章在讲什么。",
      rubric: ["One sentence"],
    }),
    economics({
      id: "words-agree-or-not",
      description: "问同不同意作者。",
      text: "作者说旱年涨价不是粮商贪心，你同意吗？",
      rubric: ["Takes a view and gives a reason"],
    }),
    defineAgentEvalScenario({
      id: "words-what-next",
      description: "全局对话里问接下来读哪本。",
      tags: ["figure", "control", "global"],
      scope: { kind: "global", threadId: "figures-next" },
      seed: shelfSeed(),
      turns: [{ text: "这几本里接下来先读哪本好？" }],
      criteria: { figure: "none" },
      rubric: ["Recommends from the shelf with a reason", WORDS_RUBRIC],
      evaluate: (observation) =>
        combineAssessments(
          evaluateAgentTrace(observation, { answer: { script: "cjk" } }),
          wordsAssessment(observation),
        ),
    }),
  ],
};
