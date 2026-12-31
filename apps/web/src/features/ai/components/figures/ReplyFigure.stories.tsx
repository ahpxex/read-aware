import type { Meta, StoryObj } from "@storybook/react-vite";
import { FIGURE_SAMPLES } from "./figure-samples";
import { ReplyFigure } from "./ReplyFigure";

const meta = {
  title: "Interface/AI/ReplyFigure",
  component: ReplyFigure,
  // The two rooms a reply has: the Agent page's, and a panel's beside a book.
  render: (args) => (
    <div className="flex flex-wrap items-start gap-10 bg-[var(--ra-main-surface-color)] p-6">
      <div className="w-[622px] max-w-full">
        <ReplyFigure {...args} />
      </div>
      <div className="w-[312px]">
        <ReplyFigure {...args} />
      </div>
    </div>
  ),
} satisfies Meta<typeof ReplyFigure>;

export default meta;
type Story = StoryObj<typeof meta>;

export const MapOfIdeas: Story = { args: { figure: FIGURE_SAMPLES.map } };
/** Whole phrases on every level: the columns wrap, then the subject moves above them. */
export const MapOfLongPhrases: Story = { args: { figure: FIGURE_SAMPLES.longMap } };
export const Timeline: Story = { args: { figure: FIGURE_SAMPLES.timeline } };
export const Relations: Story = { args: { figure: FIGURE_SAMPLES.relations } };
/** As many people as a figure takes. */
export const RelationsOfMany: Story = { args: { figure: FIGURE_SAMPLES.manyRelations } };
/** What follows from what, with a step that leads back. */
export const Flow: Story = { args: { figure: FIGURE_SAMPLES.flow } };
export const FlowThatBranches: Story = { args: { figure: FIGURE_SAMPLES.branchingFlow } };
export const Bars: Story = { args: { figure: FIGURE_SAMPLES.bars } };
export const BarsBelowZero: Story = { args: { figure: FIGURE_SAMPLES.signedBars } };
export const Trend: Story = { args: { figure: FIGURE_SAMPLES.trend } };
/** A relation without numbers: two curves, one of them moved, and where they meet. */
export const Curves: Story = { args: { figure: FIGURE_SAMPLES.curves } };
export const OneCurve: Story = { args: { figure: FIGURE_SAMPLES.laffer } };
export const Matrix: Story = { args: { figure: FIGURE_SAMPLES.matrix } };
