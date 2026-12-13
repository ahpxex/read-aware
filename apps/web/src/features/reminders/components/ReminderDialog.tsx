import { Button, Checkbox, ChoiceGroup, DateField, Dialog, TextArea, TextField, TimeField } from "@read-aware/ui";
import { REMINDER_NOTE_MAX, REMINDER_TITLE_MAX, type ReminderWeekday } from "@read-aware/core";
import { useLocale, useTranslation } from "../../../i18n";
import type { ReminderForm, ReminderFormError, ReminderRepeat } from "../lib/reminder-form";
import { weekdayName, weekdayOrder } from "../lib/reminder-summary";

type ReminderDialogProps = {
  open: boolean;
  editing: boolean;
  form: ReminderForm;
  error: ReminderFormError | null;
  saving: boolean;
  onChange: (patch: Partial<ReminderForm>) => void;
  onSubmit: () => void;
  onClose: () => void;
};

const REPEATS: ReminderRepeat[] = ["once", "daily", "weekly"];

/** Creates or edits one reminder: what, when, how often, and whether it rings as an alarm. */
export function ReminderDialog({
  open,
  editing,
  form,
  error,
  saving,
  onChange,
  onSubmit,
  onClose,
}: ReminderDialogProps) {
  const { t } = useTranslation("settings");
  const locale = useLocale();
  const fieldError = (field: ReminderFormError) =>
    error === field ? t(`reminders.editor.errors.${field}`) : undefined;
  const toggleWeekday = (day: ReminderWeekday, on: boolean) =>
    onChange({ weekdays: on ? [...form.weekdays, day] : form.weekdays.filter((candidate) => candidate !== day) });
  const timeLabels = { hoursLabel: t("reminders.editor.hours"), minutesLabel: t("reminders.editor.minutes") };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      bounded
      title={editing ? t("reminders.editor.editTitle") : t("reminders.editor.newTitle")}
    >
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto">
          <TextField
            label={t("reminders.editor.title")}
            value={form.title}
            maxLength={REMINDER_TITLE_MAX}
            placeholder={t("reminders.editor.titlePlaceholder")}
            error={fieldError("title")}
            onChange={(event) => onChange({ title: event.target.value })}
            autoFocus
          />
          <TextArea
            label={t("reminders.editor.note")}
            value={form.note}
            rows={2}
            maxLength={REMINDER_NOTE_MAX}
            error={fieldError("note")}
            onChange={(event) => onChange({ note: event.target.value })}
          />
          <ChoiceGroup
            label={t("reminders.editor.repeat")}
            value={form.repeat}
            options={REPEATS.map((value) => ({ value, label: t(`reminders.editor.repeats.${value}`) }))}
            onChange={(repeat) => onChange({ repeat })}
          />
          {form.repeat === "once" && (
            <DateField
              label={t("reminders.editor.date")}
              value={form.date}
              locale={locale}
              yearLabel={t("reminders.editor.year")}
              monthLabel={t("reminders.editor.month")}
              dayLabel={t("reminders.editor.day")}
              error={fieldError("date")}
              onChange={(date) => onChange({ date })}
            />
          )}
          {form.repeat === "weekly" && (
            <fieldset>
              <legend className="float-left mb-2 w-full font-sans text-[13px] font-medium text-fg-muted">
                {t("reminders.editor.weekdays")}
              </legend>
              <div className="clear-both flex flex-wrap gap-x-4 gap-y-2">
                {weekdayOrder(locale).map((day) => (
                  <Checkbox
                    key={day}
                    label={weekdayName(day, locale)}
                    checked={form.weekdays.includes(day)}
                    onChange={(event) => toggleWeekday(day, event.target.checked)}
                  />
                ))}
              </div>
              {error === "weekdays" && (
                <p role="alert" className="mt-2 text-[11px] leading-tight text-red-700">
                  {t("reminders.editor.errors.weekdays")}
                </p>
              )}
            </fieldset>
          )}
          <TimeField
            label={t("reminders.editor.time")}
            value={form.time}
            minuteStep={1}
            {...timeLabels}
            error={fieldError("past")}
            onChange={(time) => onChange({ time })}
          />
          <Checkbox
            label={t("reminders.editor.alarm")}
            description={t("reminders.editor.alarmDescription")}
            checked={form.alarm}
            onChange={(event) => onChange({ alarm: event.target.checked })}
          />
        </div>
        <div className="flex justify-end gap-2 pt-5">
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            {t("reminders.editor.cancel")}
          </Button>
          <Button type="submit" size="sm" disabled={saving} aria-busy={saving}>
            {t("reminders.editor.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
