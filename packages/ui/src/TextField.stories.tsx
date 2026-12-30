import type { Meta, StoryObj } from "@storybook/react-vite";
import { MagnifyingGlass } from "@phosphor-icons/react";
import { TextField } from "./TextField";

const meta = {
  title: "Design System/Components/TextField",
  component: TextField,
  argTypes: {
    variant: { control: "select", options: ["underline", "outlined", "row"] },
  },
} satisfies Meta<typeof TextField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { label: "Title", placeholder: "Enter a title" },
};

export const WithValue: Story = {
  args: { label: "Author", defaultValue: "Joan Didion" },
};

export const WithHelperText: Story = {
  args: {
    label: "Email",
    placeholder: "you@example.com",
    type: "email",
    helperText: "We will never share your email.",
  },
};

export const WithError: Story = {
  args: {
    label: "Username",
    defaultValue: "ab",
    error: "Username must be at least 3 characters.",
  },
};

export const WithLeadingIcon: Story = {
  args: {
    label: "Search",
    placeholder: "Search your shelf",
    leadingIcon: <MagnifyingGlass size={16} weight="regular" />,
  },
};

/** A title edited in place: the label stays for assistive technology only. */
export const InlineTitle: Story = {
  args: {
    label: "Collection name",
    hideLabel: true,
    textSize: "display",
    defaultValue: "Summer reading",
  },
};

/** A value typed character by character, such as a recovery key: monospace keeps 0 and O apart. */
export const Code: Story = {
  args: {
    label: "Recovery key",
    textSize: "code",
    defaultValue: "1H8ZQ-4M2KD-T7XWB-9C3NF",
    spellCheck: false,
  },
};

export const Outlined: Story = {
  args: {
    label: "Title",
    placeholder: "Enter a title",
    variant: "outlined",
  },
};

export const OutlinedWithError: Story = {
  args: {
    label: "Password",
    type: "password",
    variant: "outlined",
    error: "Password is required.",
  },
};

export const Disabled: Story = {
  args: {
    label: "Locked field",
    defaultValue: "Cannot edit",
    disabled: true,
  },
};

/** The control of a settings row: a short value at the row's end. */
export const Row: Story = {
  args: { label: "Lines", hideLabel: true, variant: "row", type: "number", defaultValue: 3, className: "w-20" },
};
