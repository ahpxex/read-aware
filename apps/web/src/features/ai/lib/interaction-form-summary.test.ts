import { expect, test } from "bun:test";
import type { InteractionFormField } from "@read-aware/core";
import { formatInteractionFormSummary } from "./interaction-form-summary";

const fields: InteractionFormField[] = [
  {
    id: "pace",
    kind: "select",
    label: "Pace",
    options: [
      { value: "slow", label: "A chapter a week" },
      { value: "fast", label: "A chapter a day" },
    ],
  },
  { id: "remind", kind: "checkbox", label: "Remind me" },
  { id: "spoilers", kind: "checkbox", label: "Spoilers" },
  { id: "minutes", kind: "number", label: "Minutes" },
  { id: "note", kind: "text", label: "Note" },
];
const checkbox = { checked: "Checked", unchecked: "Not checked" };

// A settled form shows the answer as the reader saw it, not the values sent back.
test("a settled form answer reads with option labels and checkbox words", () => {
  expect(
    formatInteractionFormSummary(
      fields,
      { pace: "fast", remind: true, spoilers: false, minutes: 20, note: null },
      checkbox,
    ),
  ).toBe("Pace: A chapter a day\nRemind me: Checked\nSpoilers: Not checked\nMinutes: 20\nNote: -");
});

test("an option value the form no longer lists, or an absent answer, still reads plainly", () => {
  expect(formatInteractionFormSummary(fields.slice(0, 2), { pace: "retired" }, checkbox)).toBe(
    "Pace: retired\nRemind me: -",
  );
});

test("a saved answer of another kind than its field reads as it was saved", () => {
  expect(formatInteractionFormSummary(fields.slice(1), { remind: "later", spoilers: null, note: true }, checkbox)).toBe(
    "Remind me: later\nSpoilers: -\nMinutes: -\nNote: true",
  );
});
