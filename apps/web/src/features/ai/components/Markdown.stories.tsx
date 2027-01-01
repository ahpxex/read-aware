import type { Meta, StoryObj } from "@storybook/react-vite";
import { Markdown } from "./Markdown";
import { MarkdownLinkDialog } from "./MarkdownLinkDialog";

// One sample exercising every element the reply surface styles: headings,
// list, table, fenced code, blockquote, inline code, emphasis.
const RICH_REPLY = [
  "## Identity-based habits",
  "",
  "The chapter's argument runs in three moves:",
  "",
  "1. Outcomes are lagging indicators of *systems*.",
  "2. Systems are lagging indicators of **identity**.",
  "3. Every action is a vote for the person you wish to become.",
  "",
  "### Where your highlights connect",
  "",
  "| Highlight | Chapter | Connection |",
  "| --- | --- | --- |",
  "| The voting metaphor | 2 | Direct statement of the thesis |",
  "| Deliberate practice passage | 3 | The mechanism behind the votes |",
  "",
  "The author models the loop almost like a routine:",
  "",
  "```python",
  "def cast_vote(identity, action):",
  "    evidence = observe(action)",
  "    return reinforce(identity, evidence)",
  "```",
  "",
  "> Every action you take is a vote for the type of person you wish to become.",
  "",
  "Inline references like `reinforce()` map back to the case studies in chapter 3.",
].join("\n");

const meta = {
  title: "Interface/AI/Markdown",
  component: Markdown,
  decorators: [
    (Story) => (
      <div className="max-w-xl bg-[var(--ra-main-surface-color)] p-4">
        <Story />
      </div>
    ),
  ],
  args: { children: RICH_REPLY },
} satisfies Meta<typeof Markdown>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The full editorial surface: headings, list, table, code, blockquote — no copy chrome, no line numbers. */
export const RichReply: Story = {};

/** How models really write: parts titled with a line in bold, one of them run into its text, and items of several lines. */
export const ChineseReply: Story = {
  args: {
    children: [
      "这句话出在第一章末尾，作者先推演了一场大旱，然后才说：",
      "",
      "> 所以旱年麦价上涨并不是粮商忽然变贪心了。贪心年年都有，变的是地里的收成。",
      "",
      "**我基本同意，但范围要窄一些**",
      "",
      "作者解释的是“价钱为什么变了”，而原因本身也必须变化。",
      "",
      "**要留三分的地方**",
      "- **它依赖前提。** 这套推演里没有人能定价，一个粮商面对的是别人也报出的价，他只能接受。",
      "- **“贪心年年都有”不等于“行为年年一样”。** 囤着不卖等更高的价，供给因此进一步往左移。",
      "  1. 先看供给；",
      "  2. 再看需求，歉年家家都愿多买一点存起来，需求也会动。",
      "",
      "**换句话说**",
      "“不是贪心”是一个关于原因的判断，不是一句免责声明。",
    ].join("\n"),
  },
};

/** A mid-stream fragment: Streamdown renders unclosed Markdown without artifacts. */
export const StreamingFragment: Story = {
  args: {
    children: "The author frames habit change as a **compounding process — each repetition is",
  },
};

/** Clicking a citation opens our themed confirmation, with a plain dim backdrop. */
export const ExternalLinkConfirmation: Story = {
  // The app mounts it once, for every reply.
  decorators: [
    (Story) => (
      <>
        <Story />
        <MarkdownLinkDialog />
      </>
    ),
  ],
  args: {
    children: "Source: [非洲 — Wikipedia](https://zh.wikipedia.org/wiki/%E9%9D%9E%E6%B4%B2).",
  },
};

/** Footnote citations jump to their note within the reply, and `↩` returns to the marker. */
export const FootnoteCitations: Story = {
  args: {
    children: [
      "Africa spans roughly 30 million square kilometres.[^1] Its population passed 1.4 billion in 2022.[^2]",
      "",
      "[^1]: [Africa — Wikipedia](https://en.wikipedia.org/wiki/Africa)",
      "[^2]: [World Population Prospects](https://population.un.org/wpp/)",
    ].join("\n"),
  },
};

/** A bare URL stops at full-width punctuation instead of swallowing the following prose. */
export const BareUrlInChineseProse: Story = {
  args: {
    children: "**TinyFish（官网：https://www.tinyfish.ai/）** 是一家公司，详见 https://www.tinyfish.ai/about。",
  },
};
