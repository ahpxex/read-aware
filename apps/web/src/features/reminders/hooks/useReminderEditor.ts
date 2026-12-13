/**
 * The reminder editor's draft: a fresh form for a new reminder or the stored
 * one's fields, the field the reader must fix, and the save in flight.
 */
import { useState } from "react";
import type { Reminder, ReminderFields } from "@read-aware/core";
import {
  fieldsFromForm,
  formFromReminder,
  newReminderForm,
  type ReminderForm,
  type ReminderFormError,
} from "../lib/reminder-form";

export type ReminderEditorTarget = { kind: "new" } | { kind: "edit"; reminder: Reminder };

export function useReminderEditor(save: (fields: ReminderFields, id?: string) => Promise<unknown>) {
  const [target, setTarget] = useState<ReminderEditorTarget | null>(null);
  const [form, setForm] = useState<ReminderForm>(() => newReminderForm());
  const [error, setError] = useState<ReminderFormError | null>(null);
  const [saving, setSaving] = useState(false);

  const open = (next: ReminderEditorTarget) => {
    setTarget(next);
    setForm(next.kind === "edit" ? formFromReminder(next.reminder) : newReminderForm());
    setError(null);
  };

  const change = (patch: Partial<ReminderForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setError(null);
  };

  const submit = async () => {
    if (!target || saving) return;
    const result = fieldsFromForm(form);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    setSaving(true);
    try {
      const saved = await save(result.fields, target.kind === "edit" ? target.reminder.id : undefined);
      if (saved) setTarget(null);
    } finally {
      setSaving(false);
    }
  };

  return {
    target,
    form,
    error,
    saving,
    open,
    change,
    submit,
    close: () => {
      if (!saving) setTarget(null);
    },
  };
}
