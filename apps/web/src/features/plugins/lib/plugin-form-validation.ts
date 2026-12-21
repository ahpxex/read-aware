/**
 * The host's check of a plugin form's declared constraints, run before the
 * form's `onSubmit` (Views 1.15) and by the settings page before it writes.
 * The rules themselves are the settings domain's (`plugin-setting-range`), so
 * the agent's writes and the forms accept the same values; this module adds
 * which fields are checked and the localized message each violation shows.
 */
import {
  dateSettingViolation,
  multiChoiceSettingValue,
  numberSettingViolation,
  textLengthViolation,
} from "@/domain/settings/plugin-setting-range";
import { formatDate, i18n } from "@/i18n";
import type { PluginFormField, PluginFormValues } from "./plugin-types";

/**
 * `visibleWhen` gates rendering only: hidden fields keep their values in the
 * form state and in the persisted object, which is what lets one settings
 * object hold a value set per variant (e.g. one voice per TTS provider). A
 * list-valued field (multiChoice) matches while it includes an expected value.
 */
export function pluginFormFieldVisible(field: PluginFormField, values: PluginFormValues): boolean {
  if (!field.visibleWhen) return true;
  const actual = values[field.visibleWhen.field];
  const expected = Array.isArray(field.visibleWhen.equals) ? field.visibleWhen.equals : [field.visibleWhen.equals];
  if (Array.isArray(actual)) return expected.some((entry) => actual.includes(entry));
  return expected.some((entry) => actual === entry || String(actual) === entry);
}

/** A `YYYY-MM-DD` date in the app language, read as the civil date it names. */
function displayDate(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return formatDate(date, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

/** The localized message for one field's value, or undefined when it is acceptable. */
export function pluginFormFieldError(field: PluginFormField, value: unknown): string | undefined {
  if (field.kind === "number") {
    const violation = numberSettingViolation(field, value);
    if (!violation) return undefined;
    const { min, max } = field;
    return i18n.t(
      violation.kind === "not-a-number"
        ? "settings.numberInvalid"
        : min !== undefined && max !== undefined
          ? "settings.numberRange"
          : min !== undefined
            ? "settings.numberMin"
            : "settings.numberMax",
      { ns: "plugins", min, max },
    );
  }
  if (field.kind === "text" || field.kind === "textarea") {
    const violation = textLengthViolation(field.maxLength, value);
    return violation ? i18n.t("viewer.editorTooLong", { ns: "plugins", count: violation.maxLength }) : undefined;
  }
  if (field.kind === "date") {
    const violation = dateSettingViolation(field, value);
    if (!violation) return undefined;
    if (violation.kind === "not-a-date") return i18n.t("validation.dateInvalid", { ns: "ui" });
    const min = field.min === undefined ? undefined : displayDate(field.min);
    const max = field.max === undefined ? undefined : displayDate(field.max);
    return i18n.t(
      min !== undefined && max !== undefined
        ? "validation.dateRange"
        : min !== undefined
          ? "validation.dateMin"
          : "validation.dateMax",
      { ns: "ui", min, max },
    );
  }
  if (field.kind === "multiChoice") {
    const result = multiChoiceSettingValue(field, value);
    if (result.ok) return undefined;
    if (result.violation.kind === "too-few") {
      return i18n.t("validation.minSelected", { ns: "ui", count: result.violation.minSelected });
    }
    return i18n.t("validation.choiceUnknown", { ns: "ui" });
  }
  return undefined;
}

/**
 * Field errors for the declared constraints of the fields visible with
 * `values`, keyed by field id, or null when the form may submit. A hidden
 * field is not checked: the user cannot see or fix it, and it keeps whatever
 * it holds for the variant that shows it.
 */
export function pluginFormErrors(fields: PluginFormField[], values: PluginFormValues): Record<string, string> | null {
  const errors: Record<string, string> = {};
  for (const field of fields) {
    if (field.kind === "secret" || !pluginFormFieldVisible(field, values)) continue;
    const error = pluginFormFieldError(field, values[field.id]);
    if (error) errors[field.id] = error;
  }
  return Object.keys(errors).length ? errors : null;
}
