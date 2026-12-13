import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { newReminderForm, type ReminderForm } from "../lib/reminder-form";
import { ReminderDialog } from "./ReminderDialog";

const NOW = new Date(2030, 0, 7, 9, 20);

/** Creates or edits a reminder: title, note, when, how often, alarm. */
const meta = {
  title: "Interface/Reminders/ReminderDialog",
  component: ReminderDialog,
  args: {
    open: true,
    editing: false,
    form: newReminderForm(NOW),
    error: null,
    saving: false,
    onChange: () => {},
    onSubmit: () => {},
    onClose: () => {},
  },
  render: function Render(args) {
    const [form, setForm] = useState<ReminderForm>(args.form);
    return (
      <ReminderDialog {...args} form={form} onChange={(patch) => setForm((current) => ({ ...current, ...patch }))} />
    );
  },
} satisfies Meta<typeof ReminderDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A new one-off reminder at the next whole hour. */
export const NewOneOff: Story = {};

/** A weekly alarm being edited, two weekdays picked. */
export const EditWeeklyAlarm: Story = {
  args: {
    editing: true,
    form: {
      ...newReminderForm(NOW),
      title: "Book club chapter",
      repeat: "weekly",
      weekdays: [1, 4],
      time: "20:30",
      alarm: true,
    },
  },
};

/** Saving a weekly reminder with no day picked. */
export const MissingWeekdays: Story = {
  args: {
    form: { ...newReminderForm(NOW), title: "Read", repeat: "weekly", weekdays: [] },
    error: "weekdays",
  },
};

/** A one-off whose moment has already passed. */
export const InThePast: Story = {
  args: { form: { ...newReminderForm(NOW), title: "Read", time: "08:00" }, error: "past" },
};
