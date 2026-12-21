import { beforeAll, describe, expect, test } from "bun:test";
import { initI18n } from "@/i18n";
import { pluginFormErrors, pluginFormFieldError, pluginFormFieldVisible } from "./plugin-form-validation";
import type { PluginFormField } from "./plugin-types";

beforeAll(async () => {
  await initI18n("en");
});

const weekdays: PluginFormField = {
  kind: "multiChoice",
  id: "weekdays",
  label: "Repeat on",
  options: [
    { value: "mon", label: "Mon" },
    { value: "tue", label: "Tue" },
    { value: "wed", label: "Wed" },
  ],
  minSelected: 1,
};

describe("declared constraints on submit (views 1.15)", () => {
  test("a date outside its bounds names the bounds in the app language", () => {
    const both: PluginFormField = { kind: "date", id: "d", label: "D", min: "2027-03-01", max: "2027-03-31" };
    expect(pluginFormFieldError(both, "2027-04-01")).toBe("Choose a date from Mar 1, 2027 to Mar 31, 2027.");
    expect(pluginFormFieldError({ ...both, max: undefined }, "2027-02-28")).toBe(
      "Choose a date on or after Mar 1, 2027.",
    );
    expect(pluginFormFieldError({ ...both, min: undefined }, "2027-04-01")).toBe(
      "Choose a date on or before Mar 31, 2027.",
    );
    // The bounds are inclusive, and an unset date is not out of range.
    expect(pluginFormFieldError(both, "2027-03-01")).toBeUndefined();
    expect(pluginFormFieldError(both, "2027-03-31")).toBeUndefined();
    expect(pluginFormFieldError(both, "")).toBeUndefined();
    expect(pluginFormFieldError(both, "2027-02-30")).toBe("Choose a date.");
  });

  test("a multiChoice selection below its minimum, or naming no option, is a field error", () => {
    expect(pluginFormFieldError(weekdays, [])).toBe("Choose at least 1 option.");
    expect(pluginFormFieldError({ ...weekdays, minSelected: 2 }, ["mon"])).toBe("Choose at least 2 options.");
    expect(pluginFormFieldError(weekdays, ["tue"])).toBeUndefined();
    expect(pluginFormFieldError(weekdays, ["someday"])).toBe("Choose from the listed options.");
    expect(pluginFormFieldError(weekdays, "mon")).toBe("Choose from the listed options.");
  });

  test("text longer than maxLength is an error, not a truncation", () => {
    const title: PluginFormField = { kind: "text", id: "t", label: "T", maxLength: 5 };
    expect(pluginFormFieldError(title, "12345")).toBeUndefined();
    expect(pluginFormFieldError(title, "123456")).toBe("Use at most 5 characters.");
    expect(pluginFormFieldError({ kind: "textarea", id: "n", label: "N", maxLength: 2 }, "abc")).toBe(
      "Use at most 2 characters.",
    );
    expect(pluginFormFieldError({ kind: "text", id: "free", label: "Free" }, "x".repeat(10_000))).toBeUndefined();
  });

  test("number bounds hold on a plugin form as they do on the settings page", () => {
    const limit: PluginFormField = { kind: "number", id: "n", label: "N", min: 1, max: 10 };
    expect(pluginFormFieldError(limit, 11)).toBe("Enter a number from 1 to 10.");
    expect(pluginFormFieldError(limit, 10)).toBeUndefined();
  });

  test("only visible fields are checked: a hidden field keeps what it holds", () => {
    const fields: PluginFormField[] = [
      {
        kind: "choice",
        id: "repeat",
        label: "Repeat",
        options: [
          { value: "once", label: "Once" },
          { value: "weekly", label: "Weekly" },
        ],
      },
      { ...weekdays, visibleWhen: { field: "repeat", equals: "weekly" } },
      { kind: "date", id: "date", label: "Date", min: "2027-01-01", visibleWhen: { field: "repeat", equals: "once" } },
    ];
    expect(pluginFormErrors(fields, { repeat: "once", weekdays: [], date: "2027-01-02" })).toBeNull();
    expect(pluginFormErrors(fields, { repeat: "weekly", weekdays: [], date: "2026-01-01" })).toEqual({
      weekdays: "Choose at least 1 option.",
    });
  });

  test("visibleWhen on a multiChoice field matches while its selection includes a value", () => {
    const field: PluginFormField = {
      kind: "time",
      id: "weekendTime",
      label: "Weekend time",
      visibleWhen: { field: "weekdays", equals: ["sat", "sun"] },
    };
    expect(pluginFormFieldVisible(field, { weekdays: ["mon", "sun"] })).toBe(true);
    expect(pluginFormFieldVisible(field, { weekdays: ["mon"] })).toBe(false);
    expect(pluginFormFieldVisible(field, { weekdays: [] })).toBe(false);
  });
});
