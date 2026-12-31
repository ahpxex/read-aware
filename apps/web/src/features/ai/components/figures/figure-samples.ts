/** Figures as an assistant draws them, one of each kind and the awkward ones, for the stories and the tests. */
import type { DrawnFigure, FigureSource } from "@read-aware/core";

const at = (chapterIndex: number, chapterTitle: string): { source: FigureSource } => ({
  source: { bookId: "karamazov", chapterIndex, chapterTitle },
});
const between = (names: readonly string[], ...links: readonly (readonly [string, string, string?])[]) =>
  links.map(([from, to, label]) => ({
    from: names.indexOf(from),
    to: names.indexOf(to),
    ...(label ? { label } : {}),
  }));

const FAMILY = ["费奥多尔", "德米特里", "伊万", "阿辽沙", "格鲁申卡", "卡捷琳娜"];
const HOUSEHOLDS = [
  "Fyodor Pavlovitch",
  "Dmitri",
  "Ivan",
  "Alyosha",
  "Grushenka",
  "Katerina Ivanovna",
  "Smerdyakov",
  "Father Zossima",
  "Grigory",
  "Lise",
];
const SPIRAL = ["货币增发", "物价上涨", "工人要求涨薪", "成本上升", "企业提价"];
const CRISIS = [
  "Banks lend against rising house prices",
  "More buyers can borrow",
  "House prices rise",
  "Loans are packaged and sold",
  "Lenders check borrowers less",
  "Interest rates go up",
  "Defaults spread",
];

export const FIGURE_SAMPLES = {
  map: {
    kind: "map",
    title: "伊万的看法",
    branches: [
      {
        text: "无辜者的苦难",
        ...at(34, "反叛"),
        children: [{ text: "孩子为什么受苦", ...at(34, "反叛") }, { text: "退回入场券" }],
      },
      { text: "没有不朽", children: [{ text: "一切都可以做" }] },
      { text: "宗教大法官", children: [{ text: "自由是重担" }, { text: "奇迹、神秘、权威" }] },
    ],
  },
  longMap: {
    kind: "map",
    title: "Why the division of labour makes a nation richer",
    branches: [
      {
        text: "Dexterity: a worker who does one thing all day does it better",
        children: [
          {
            text: "The nail maker",
            children: [
              { text: "A few hundred a day by a common smith" },
              { text: "2,300 by a boy who does nothing else" },
            ],
          },
        ],
      },
      { text: "Time is no longer lost passing from one kind of work to another" },
      {
        text: "Machines",
        children: [
          { text: "Invented by workmen looking for an easier way" },
          { text: "Then by those who make machines their trade" },
        ],
      },
    ],
  },
  timeline: {
    kind: "timeline",
    title: "三天里的事",
    events: [
      { when: "第一天", text: "一家人在修道院见面", detail: "父子当众争吵", ...at(8, "丑事") },
      { when: "第二天", text: "伊万讲《宗教大法官》", detail: "当晚佐西马长老去世", ...at(35, "宗教大法官") },
      { when: "第三天夜里", text: "费奥多尔被杀", detail: "德米特里在莫克罗耶被捕" },
      { when: "两个月后", text: "开庭审判", detail: "前一晚斯麦尔佳科夫自杀" },
    ],
  },
  relations: {
    kind: "relations",
    title: "德米特里和这些人",
    people: FAMILY.map((text) => ({
      text,
      ...(text === "德米特里" ? { main: true } : {}),
      ...(text === "格鲁申卡" ? at(20, "两个女人在一起") : {}),
    })),
    links: between(
      FAMILY,
      ["费奥多尔", "德米特里", "长子"],
      ["费奥多尔", "伊万", "次子"],
      ["费奥多尔", "阿辽沙", "三子"],
      ["德米特里", "格鲁申卡", "爱上"],
      ["德米特里", "卡捷琳娜", "未婚妻"],
      ["伊万", "卡捷琳娜", "爱慕"],
    ),
  },
  manyRelations: {
    kind: "relations",
    title: "The Karamazov households",
    people: HOUSEHOLDS.map((text) => ({ text, ...(text === "Alyosha" ? { main: true } : {}) })),
    links: between(
      HOUSEHOLDS,
      ["Fyodor Pavlovitch", "Dmitri", "father"],
      ["Fyodor Pavlovitch", "Ivan", "father"],
      ["Fyodor Pavlovitch", "Alyosha", "father"],
      ["Fyodor Pavlovitch", "Smerdyakov", "said to be his son"],
      ["Fyodor Pavlovitch", "Grushenka", "wants to marry"],
      ["Dmitri", "Grushenka", "in love"],
      ["Dmitri", "Katerina Ivanovna", "engaged"],
      ["Ivan", "Katerina Ivanovna", "in love"],
      ["Grigory", "Smerdyakov", "raised him"],
      ["Alyosha", "Father Zossima", "novice"],
      ["Alyosha", "Lise", "engaged"],
      ["Ivan", "Smerdyakov", "talks with"],
    ),
  },
  flow: {
    kind: "flow",
    title: "工资和物价的螺旋",
    steps: SPIRAL.map((text) => ({ text, ...(text === "物价上涨" ? { detail: "钱变多，东西没有变多" } : {}) })),
    links: between(
      SPIRAL,
      ["货币增发", "物价上涨"],
      ["物价上涨", "工人要求涨薪", "生活变贵"],
      ["工人要求涨薪", "成本上升"],
      ["成本上升", "企业提价"],
      ["企业提价", "物价上涨", "又一轮"],
    ),
  },
  branchingFlow: {
    kind: "flow",
    title: "How the housing bubble burst",
    steps: CRISIS.map((text) => ({ text })),
    links: between(
      CRISIS,
      [CRISIS[0]!, CRISIS[1]!],
      [CRISIS[0]!, CRISIS[3]!, "to spread the risk"],
      [CRISIS[1]!, CRISIS[2]!],
      [CRISIS[2]!, CRISIS[0]!, "seems safe"],
      [CRISIS[3]!, CRISIS[4]!],
      [CRISIS[4]!, CRISIS[6]!],
      [CRISIS[5]!, CRISIS[6]!],
    ),
  },
  bars: {
    kind: "bars",
    title: "今年各书的阅读时间",
    unit: "小时",
    bars: [
      { text: "如何用提问解决问题", value: 47 },
      { text: "Refactoring", value: 41.5 },
      { text: "卡拉马佐夫兄弟", value: 12 },
    ],
  },
  signedBars: {
    kind: "bars",
    title: "Change in output, 1930",
    unit: "%",
    bars: [
      { text: "Coal", value: -12 },
      { text: "Steel", value: -31 },
      { text: "Electricity", value: 4 },
    ],
  },
  trend: {
    kind: "trend",
    title: "美国收入最高的 10% 拿走多少",
    unit: "%",
    lines: [
      {
        name: "美国",
        points: (
          [
            ["1910", 41],
            ["1928", 49],
            ["1945", 34],
            ["1970", 33],
            ["1990", 40],
            ["2010", 48],
          ] as const
        ).map(([when, value]) => ({ when, value, ...at(8, "两个世界") })),
      },
      {
        name: "欧洲",
        points: (
          [
            ["1910", 46],
            ["1928", 41],
            ["1945", 31],
            ["1970", 32],
            ["1990", 32],
            ["2010", 35],
          ] as const
        ).map(([when, value]) => ({ when, value })),
      },
    ],
  },
  curves: {
    kind: "curves",
    title: "需求增加以后",
    x: "数量",
    y: "价格",
    curves: [
      { text: "供给", shape: "rising", ...at(4, "供给与需求") },
      { text: "需求", shape: "falling" },
      { text: "新的需求", shape: "falling", shift: "right" },
    ],
    crossings: [
      { from: 0, to: 1, label: "原来的均衡" },
      { from: 0, to: 2, label: "新的均衡" },
    ],
  },
  laffer: {
    kind: "curves",
    title: "The Laffer curve",
    x: "Tax rate",
    y: "Revenue",
    curves: [{ text: "Revenue", shape: "hump" }],
    crossings: [],
  },
  matrix: {
    kind: "matrix",
    title: "四种物品",
    x: { name: "排他性", low: "谁都能用", high: "不付钱不能用" },
    y: { name: "竞争性", low: "一个人用不影响别人", high: "用了就少一份" },
    cells: [
      { text: "冰淇淋、衣服", x: "high", y: "high", ...at(11, "公共物品") },
      { text: "海里的鱼、不收费的拥挤道路", x: "low", y: "high" },
      { text: "有线电视", x: "high", y: "low" },
      { text: "国防、路灯", x: "low", y: "low" },
    ],
  },
} satisfies Record<string, DrawnFigure>;
