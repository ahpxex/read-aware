import { Bell, DotsThree, Plus } from "@phosphor-icons/react";
import { useAtomValue } from "jotai";
import type { Reminder } from "@read-aware/core";
import {
  Button,
  DropdownMenu,
  EmptyState,
  InlineError,
  SettingsRow,
  Spinner,
  Toggle,
  iconButtonClassName,
} from "@read-aware/ui";
import { useLocale, useTranslation } from "../../../i18n";
import { describeError } from "../../../i18n/describe-error";
import { pluginDisplayName } from "../../../i18n/plugin-text";
import { libraryBooksAtom } from "../../library";
import { installedPluginsAtom } from "../../plugins";
import { SettingsGroup, SettingsPage } from "../../settings";
import { useReminderActions } from "../hooks/useReminderActions";
import { useReminderEditor } from "../hooks/useReminderEditor";
import { useReminders } from "../hooks/useReminders";
import { useReceiveReminders } from "../hooks/useReceiveReminders";
import { useReadingNotifications } from "../hooks/useReadingNotifications";
import { refreshReminders } from "../lib/reminders-store";
import { momentLabel, scheduleSummary } from "../lib/reminder-summary";
import { REMINDERS_MAX, remindersFull } from "../../../domain/reminders";
import { ReadingNotificationsGroup } from "./ReadingNotificationsGroup";
import { ReminderDialog } from "./ReminderDialog";

/** Settings → Reminders: the synced reminders, this device's reading
 * notifications, and how this device rings and notifies. */
export function RemindersPanel() {
  const { t } = useTranslation(["settings", "common"]);
  const { t: tSettings } = useTranslation("settings");
  const locale = useLocale();
  const snapshot = useReminders();
  const actions = useReminderActions();
  const editor = useReminderEditor(actions.save);
  const device = useReceiveReminders();
  const reading = useReadingNotifications();
  // Either kind of notification needs the permission to notify.
  const notifies = device.receive || reading.active;
  const books = useAtomValue(libraryBooksAtom);
  const plugins = useAtomValue(installedPluginsAtom);
  const failure = snapshot.status === "failed" ? describeError(snapshot.error) : null;
  const full = remindersFull(snapshot.reminders);
  // The alarm permission matters only once a reminder would ring as one.
  const hasAlarms = snapshot.reminders.some((reminder) => reminder.enabled && reminder.alarm);

  const setBy = (reminder: Reminder): string | null => {
    if (reminder.origin === "agent") return t("reminders.list.setByAgent");
    if (!reminder.origin.startsWith("plugin:")) return null;
    const plugin = plugins.find((candidate) => `plugin:${candidate.manifest.id}` === reminder.origin);
    return t("reminders.list.setByPlugin", {
      name: plugin ? pluginDisplayName(plugin.manifest) : reminder.origin.slice("plugin:".length),
    });
  };

  const details = (reminder: Reminder): string => {
    const book = reminder.bookId ? books.find((candidate) => candidate.id === reminder.bookId) : undefined;
    return [
      scheduleSummary(reminder.schedule, tSettings, locale),
      // A one-off's schedule already names its moment; a repeating one names its next.
      reminder.schedule.kind === "once"
        ? reminder.enabled && !reminder.nextAt
          ? t("reminders.list.past")
          : null
        : reminder.enabled && reminder.nextAt
          ? t("reminders.list.next", { at: momentLabel(reminder.nextAt, locale) })
          : null,
      reminder.enabled ? null : t("reminders.list.off"),
      reminder.alarm ? t("reminders.list.alarm") : null,
      book ? t("reminders.list.book", { title: book.title }) : null,
      setBy(reminder),
    ]
      .filter(Boolean)
      .join(t("reminders.list.separator"));
  };

  const newButton = (
    <Button variant="outline" size="sm" disabled={full} onClick={() => editor.open({ kind: "new" })}>
      <Plus size={14} aria-hidden="true" />
      {t("reminders.list.new")}
    </Button>
  );

  return (
    <SettingsPage title={t("reminders.title")} description={t("reminders.description")}>
      {failure && (
        <InlineError
          onRetry={failure.retryable ? () => void refreshReminders() : undefined}
          retryLabel={t("common:errorBoundary.retry")}
        >
          {failure.body}
        </InlineError>
      )}

      {snapshot.missed.length > 0 && (
        <SettingsGroup
          title={t("reminders.missed.title")}
          description={t("reminders.missed.description")}
          aside={
            <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void actions.clearMissed()}>
              {t("reminders.missed.clear")}
            </Button>
          }
        >
          {snapshot.missed.map((missed, index) => (
            <SettingsRow
              key={`${missed.reminderId}:${missed.at}`}
              borderless={index === 0}
              title={missed.title}
              description={momentLabel(missed.at, locale)}
            />
          ))}
        </SettingsGroup>
      )}

      <SettingsGroup
        title={t("reminders.list.title")}
        aside={snapshot.reminders.length > 0 ? <div className="ml-auto">{newButton}</div> : undefined}
        description={full ? t("reminders.list.full", { max: REMINDERS_MAX }) : undefined}
      >
        {snapshot.status === "loading" ? (
          <div className="flex justify-center py-8">
            <Spinner size="sm" />
          </div>
        ) : snapshot.reminders.length === 0 ? (
          failure ? null : (
            <EmptyState
              className="py-10"
              icon={<Bell size={28} aria-hidden="true" />}
              title={t("reminders.empty.title")}
              description={t("reminders.empty.description")}
              action={newButton}
            />
          )
        ) : (
          snapshot.reminders.map((reminder, index) => (
            <SettingsRow
              key={reminder.id}
              borderless={index === 0}
              title={reminder.title}
              description={details(reminder)}
              control={
                <div className="flex items-center gap-1">
                  <Toggle
                    aria-label={t("reminders.list.enabled", { title: reminder.title })}
                    checked={reminder.enabled}
                    onChange={(enabled) => void actions.setEnabled(reminder.id, enabled)}
                  />
                  <DropdownMenu
                    align="right"
                    triggerLabel={t("reminders.list.more", { title: reminder.title })}
                    trigger={
                      <span className={iconButtonClassName({ size: "sm" })}>
                        <DotsThree size={16} weight="bold" aria-hidden="true" />
                      </span>
                    }
                    items={[
                      { label: t("reminders.list.edit"), onClick: () => editor.open({ kind: "edit", reminder }) },
                      {
                        label: t("reminders.list.remove"),
                        destructive: true,
                        onClick: () => void actions.remove(reminder.id),
                      },
                    ]}
                  />
                </div>
              }
            />
          ))
        )}
      </SettingsGroup>

      <ReadingNotificationsGroup reading={reading} />

      <SettingsGroup title={t("reminders.device.title")}>
        <SettingsRow
          borderless
          title={t("reminders.device.receive.title")}
          description={t("reminders.device.receive.description")}
          control={
            <Toggle
              aria-label={t("reminders.device.receive.title")}
              checked={device.receive}
              disabled={device.busy}
              aria-busy={device.busy}
              onChange={(receive) => void device.set(receive)}
            />
          }
        />
        {notifies && snapshot.permission === "prompt" && (
          <SettingsRow
            title={t("reminders.device.permission.title")}
            description={t("reminders.device.permission.prompt")}
            control={
              <Button variant="outline" size="sm" onClick={() => void actions.requestPermission()}>
                {t("reminders.device.permission.allow")}
              </Button>
            }
          />
        )}
        {notifies && snapshot.permission === "denied" && (
          <SettingsRow
            title={t("reminders.device.permission.title")}
            description={t("reminders.device.permission.denied")}
          />
        )}
        {device.receive && hasAlarms && snapshot.alarmPermission === "prompt" && (
          <SettingsRow
            title={t("reminders.device.alarms.title")}
            description={t("reminders.device.alarms.prompt")}
            control={
              <Button variant="outline" size="sm" onClick={() => void actions.requestAlarmPermission()}>
                {t("reminders.device.alarms.allow")}
              </Button>
            }
          />
        )}
        {device.receive && hasAlarms && snapshot.alarmPermission === "denied" && (
          <SettingsRow title={t("reminders.device.alarms.title")} description={t("reminders.device.alarms.denied")} />
        )}
      </SettingsGroup>

      <ReminderDialog
        open={editor.target !== null}
        editing={editor.target?.kind === "edit"}
        form={editor.form}
        error={editor.error}
        saving={editor.saving}
        onChange={editor.change}
        onSubmit={() => void editor.submit()}
        onClose={editor.close}
      />
    </SettingsPage>
  );
}
