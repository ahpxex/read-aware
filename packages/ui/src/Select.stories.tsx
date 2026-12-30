import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { Select } from "./Select";
import { SettingsRow } from "./SettingsRow";

const sampleOptions = [
  { label: "Date added", value: "date" },
  { label: "Title", value: "title" },
  { label: "Author", value: "author" },
  { label: "Rating", value: "rating" },
];

function ControlledSelect() {
  const [value, setValue] = useState("title");
  return (
    <div className="flex flex-col gap-4">
      <Select label="Sort by" options={sampleOptions} value={value} onChange={setValue} />
      <p className="text-sm text-fg-muted">Selected: {value}</p>
    </div>
  );
}

const meta = {
  title: "Design System/Components/Select",
  component: Select,
} satisfies Meta<typeof Select>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    label: "Sort by",
    options: sampleOptions,
    defaultValue: "date",
  },
};

export const WithPlaceholder: Story = {
  args: {
    label: "Category",
    options: sampleOptions,
    placeholder: "Choose a category...",
  },
};

export const WithHelperText: Story = {
  args: {
    label: "Sort by",
    options: sampleOptions,
    defaultValue: "date",
    helperText: "Controls the order of your reading list",
  },
};

export const WithError: Story = {
  args: {
    label: "Genre",
    options: sampleOptions,
    placeholder: "Select a genre...",
    error: "Please select a genre",
  },
};

export const Outlined: Story = {
  args: {
    label: "Sort by",
    options: sampleOptions,
    defaultValue: "date",
    variant: "outlined",
  },
};

export const OutlinedWithError: Story = {
  args: {
    label: "Genre",
    options: sampleOptions,
    placeholder: "Select a genre...",
    variant: "outlined",
    error: "Please select a genre",
  },
};

/** A page's title that says which of the options the page shows; the list is wider than a short title. */
export const Title: Story = {
  args: {
    ariaLabel: "Sort by",
    options: sampleOptions,
    defaultValue: "date",
    variant: "title",
  },
};

/** The control of a settings row: the row's type size; the list, wider than a short value, ends where the row does. */
export const Row: Story = {
  args: { ariaLabel: "Sort by", options: sampleOptions, defaultValue: "title", variant: "row" },
  render: (args) => <SettingsRow title="Sort by" control={<Select {...args} />} />,
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByRole("combobox", { name: "Sort by" });
    await userEvent.click(trigger);
    const list = within(document.body).getByRole("listbox", { name: "Sort by" });
    const surface = list.closest("[data-ui-portal]");
    await expect(surface?.getBoundingClientRect().right).toBeCloseTo(trigger.getBoundingClientRect().right, 0);
  },
};

/** Two kinds of choice in one list: a group with a name stands apart under it. */
export const Grouped: Story = {
  args: {
    ariaLabel: "Show",
    variant: "title",
    defaultValue: "all",
    options: [
      { label: "All notes", value: "all" },
      { label: "Highlights", value: "highlights" },
      { label: "Walden", value: "walden", group: "Books" },
      { label: "Pale Fire", value: "pale-fire", group: "Books" },
    ],
  },
  play: async ({ canvasElement }) => {
    const title = within(canvasElement).getByRole("combobox", { name: "Show" });
    await userEvent.click(title);
    const books = within(document.body).getByRole("group", { name: "Books" });
    await expect(within(books).getAllByRole("option")).toHaveLength(2);
    // The keys go through both kinds as one list.
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await expect(title).toHaveTextContent("Walden");
  },
};

export const Controlled: Story = {
  render: () => <ControlledSelect />,
  args: {
    label: "",
    options: [],
  },
};

export const Disabled: Story = {
  args: {
    label: "Sort by",
    options: sampleOptions,
    defaultValue: "date",
    disabled: true,
  },
};

/**
 * A header row pinned above the options and an accessory inside each option —
 * the shape a picker uses for "Import…" plus per-row file facts.
 */
export const WithPopupHeaderAndAccessories: Story = {
  args: {
    label: "Font",
    defaultValue: "serif",
    options: [
      {
        label: "JetBrains Mono",
        value: "mono",
        accessory: <span className="text-eyebrow text-fg-subtle">WOFF · 27 KB</span>,
      },
      {
        label: "Source Serif 4",
        value: "serif",
        accessory: <span className="text-eyebrow text-fg-subtle">OTF · 236 KB</span>,
      },
    ],
    popupHeader: (close) => (
      <button
        type="button"
        onClick={close}
        className="mb-1 flex w-full items-center gap-2 rounded-control border-b border-border px-2.5 pb-2 pt-1.5 text-left text-sm text-fg-muted transition-colors hover:bg-fill hover:text-fg"
      >
        Import font…
      </button>
    ),
  },
};

/** Pointer opening and keyboard opening start on the same selected option. */
export const KeyboardAfterPointerOpen: Story = {
  args: { label: "Sort by", options: sampleOptions, defaultValue: "date" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const trigger = canvas.getByRole("combobox", { name: "Sort by" });
    await userEvent.click(trigger);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect(trigger).toHaveTextContent("Title");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
  },
};
