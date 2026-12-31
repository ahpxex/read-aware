import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { Button } from "./Button";
import { Section } from "./Section";
import { Body } from "./typography/Body";

const meta = {
  title: "Design System/Components/Section",
  component: Section,
} satisfies Meta<typeof Section>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    title: "Source",
    description: "Where this note entered your reading trace.",
    children: <Body className="text-sm">Frankenstein, chapter 4</Body>,
  },
};

/** In a phone's width a long title and a long action do not share a line: the action drops, the title keeps its own. */
export const NarrowWithAction: Story = {
  args: {
    title: "Ваши напоминания",
    actions: (
      <Button size="sm" variant="outline">
        Создать новое напоминание
      </Button>
    ),
    children: <Body className="text-sm">Пока нет напоминаний.</Body>,
  },
  decorators: [
    (Story) => (
      <div className="w-[300px]">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = canvas.getByRole("heading").getBoundingClientRect();
    const action = canvas.getByRole("button").getBoundingClientRect();
    await expect(title.height).toBeLessThan(30);
    await expect(action.top).toBeGreaterThanOrEqual(title.bottom);
  },
};

/** With room for both they share the line. */
export const WithAction: Story = {
  args: {
    title: "Your reminders",
    actions: (
      <Button size="sm" variant="outline">
        New reminder
      </Button>
    ),
    children: <Body className="text-sm">No reminders yet.</Body>,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = canvas.getByRole("heading").getBoundingClientRect();
    const action = canvas.getByRole("button").getBoundingClientRect();
    await expect(action.top).toBeLessThan(title.bottom);
  },
};

/** In a panel beside the page, under the panel's own small name. */
export const Quiet: Story = {
  args: { title: "On this page", quiet: true, children: <Body className="text-sm">dilemma</Body> },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("heading", { name: "On this page" })).toBeVisible();
  },
};
