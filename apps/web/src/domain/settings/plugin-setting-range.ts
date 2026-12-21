import { isCalendarDate } from "@read-aware/core";

/**
 * The values a declared plugin form field accepts. One rule per field kind for
 * every write path — a plugin form's submit, the plugin's settings page and
 * the settings domain (the agent, other plugins) — so a stored value is always
 * within what the declaration allows.
 */
export type NumberSettingBounds = { min?: number; max?: number };

/** The violated bounds for `value`, or null when it is an acceptable number. */
export function numberSettingViolation(
  bounds: NumberSettingBounds,
  value: unknown,
): { kind: "not-a-number" } | { kind: "out-of-range"; min?: number; max?: number } | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return { kind: "not-a-number" };
  if ((bounds.min !== undefined && value < bounds.min) || (bounds.max !== undefined && value > bounds.max)) {
    return { kind: "out-of-range", min: bounds.min, max: bounds.max };
  }
  return null;
}

/** Inclusive `YYYY-MM-DD` bounds of a `date` field. */
export type DateSettingBounds = { min?: string; max?: string };

/**
 * Why `value` is not an acceptable date, or null when it is. `""` is an unset
 * date and always acceptable; `YYYY-MM-DD` strings compare in calendar order.
 */
export function dateSettingViolation(
  bounds: DateSettingBounds,
  value: unknown,
): { kind: "not-a-date" } | { kind: "out-of-range"; min?: string; max?: string } | null {
  if (value === "") return null;
  if (!isCalendarDate(value)) return { kind: "not-a-date" };
  if ((bounds.min !== undefined && value < bounds.min) || (bounds.max !== undefined && value > bounds.max)) {
    return { kind: "out-of-range", min: bounds.min, max: bounds.max };
  }
  return null;
}

/** The declared length limit `value` exceeds, or null. Length is in UTF-16 code units, as inputs count it. */
export function textLengthViolation(
  maxLength: number | undefined,
  value: unknown,
): { kind: "too-long"; maxLength: number } | null {
  if (maxLength === undefined || typeof value !== "string" || value.length <= maxLength) return null;
  return { kind: "too-long", maxLength };
}

export type MultiChoiceSettingField = { options: { value: string }[]; minSelected?: number };

export type MultiChoiceSettingResult =
  | { ok: true; value: string[] }
  | { ok: false; violation: { kind: "not-a-list" } | { kind: "unknown"; values: string[] } }
  | { ok: false; violation: { kind: "too-few"; minSelected: number }; value: string[] };

/**
 * A `multiChoice` value in canonical form: the selected option values in
 * declaration order, each once. A list naming an unknown option is rejected,
 * not trimmed — a write that meant something the field cannot hold must fail
 * rather than store less than was asked. Too few selections is reported with
 * the canonical value, so a form can keep showing what was picked.
 */
export function multiChoiceSettingValue(field: MultiChoiceSettingField, value: unknown): MultiChoiceSettingResult {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    return { ok: false, violation: { kind: "not-a-list" } };
  }
  const known = new Set(field.options.map((option) => option.value));
  const unknown = (value as string[]).filter((entry) => !known.has(entry));
  if (unknown.length > 0) return { ok: false, violation: { kind: "unknown", values: [...new Set(unknown)] } };
  const selected = new Set(value as string[]);
  const canonical = field.options.map((option) => option.value).filter((option) => selected.has(option));
  const minSelected = field.minSelected ?? 0;
  if (canonical.length < minSelected) {
    return { ok: false, violation: { kind: "too-few", minSelected }, value: canonical };
  }
  return { ok: true, value: canonical };
}
