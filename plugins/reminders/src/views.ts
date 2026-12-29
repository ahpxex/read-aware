/**
 * Settings → Reminders, as host-rendered views: what stands in the way of
 * notifications on this device, what it missed, the reminders (a list whose
 * rows open a detail with an on/off switch, Edit and Delete) with whether they
 * ring here, and its reading notifications.
 *
 * Every write the reader makes here records the reader's act (`as:
 * "reader"`), so a reminder set on this page shows as theirs, not the
 * plugin's.
 */
import type {
  PluginAction,
  PluginBlock,
  PluginContext,
  PluginDisposable,
  PluginFormField,
  PluginFormValues,
  PluginListItem,
  PluginView,
  PluginViewChannel,
  PluginViewResult,
} from "@read-aware/plugin-types";
import {
  fieldsFromForm,
  formFromReminder,
  formFromValues,
  formValues,
  momentLabel,
  newReminderForm,
  NOTE_MAX,
  type Reminder,
  type ReminderForm,
  type ReminderFormError,
  REMINDERS_MAX,
  scheduleSummary,
  TITLE_MAX,
  weekdayName,
  weekdayOrder,
} from "./schedule";
import { type StringKey, tr } from "./strings";

type Delivery = NonNullable<PluginContext["services"]["reminderDelivery"]>;
type Commands = NonNullable<NonNullable<PluginContext["domains"]["reminders"]>["commands"]>;
type Permission = Awaited<ReturnType<Delivery["permission"]>>;
type AlarmPermission = Awaited<ReturnType<Delivery["alarmPermission"]>>;

/** This device's settings the page shows and writes (`settingsAccess`). */
export const DEVICE_SETTINGS = {
  receive: "general.receiveReminders",
  reading: "general.readingNotifications",
  daily: "general.readingDailySummary",
  weekly: "general.readingWeeklyReview",
  idle: "general.readingIdleNudge",
  time: "general.readingNotificationTime",
} as const;
type DeviceSetting = keyof typeof DEVICE_SETTINGS;
type DeviceSettings = { [K in DeviceSetting]: K extends "time" ? string : boolean };

const EDITOR_ERRORS: Record<ReminderFormError, { field: string; text: StringKey }> = {
  title: { field: "title", text: "errorTitle" },
  note: { field: "note", text: "errorNote" },
  date: { field: "date", text: "errorDate" },
  past: { field: "time", text: "errorPast" },
  weekdays: { field: "weekdays", text: "errorWeekdays" },
};

/** The stable code of a failure, for the host's localized error copy. */
export function errorCode(error: unknown): string {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : "ipc/unknown";
}

export function createReminderViews(ctx: PluginContext) {
  const reminders = ctx.domains.reminders;
  const delivery = ctx.services.reminderDelivery;
  const settings = ctx.domains.settings;
  if (!reminders?.commands || !delivery || !settings) throw new Error("Reminders need reminders:manage");
  const commands: Commands = reminders.commands;
  const asReader = { as: "reader" } as const;

  const t = (key: StringKey, params?: Record<string, string | number>) => tr(ctx.locale, key, params);
  const scheduleWords = () => ({
    daily: (time: string) => t("scheduleDaily", { time }),
    weekly: (weekdays: string, time: string) => t("scheduleWeekly", { weekdays, time }),
    separator: t("scheduleSeparator"),
  });
  // The plugin log is the only place a failure here could be reported; when
  // writing to it fails too, there is nowhere left to say so.
  const warn = (event: string) => ctx.services.logging.write({ level: "warn", event }).catch(() => undefined);

  /**
   * Asks for the permission to notify the first time it matters (saving a
   * reminder, turning a notification on), never on opening the page; the host
   * asks only while the OS still can. What was saved stays saved either way,
   * and the page shows the answer.
   */
  const askToNotify = async () => {
    try {
      await delivery.requestPermission();
    } catch {
      await warn("reminders.permission-request-failed");
    }
  };

  /** The book a reminder opens, by title; none when it is gone or the shelf cannot be read. */
  const bookTitle = async (bookId: string | undefined): Promise<string | undefined> => {
    if (!bookId || !ctx.domains.library) return undefined;
    try {
      return (await ctx.domains.library.queries.books.get(bookId))?.title;
    } catch {
      await warn("reminders.book-read-failed");
      return undefined;
    }
  };

  const setBy = (reminder: Reminder): string | null => {
    if (reminder.origin === "agent") return t("setByAgent");
    return reminder.origin.startsWith("plugin:") ? t("setByPlugin") : null;
  };

  const details = (reminder: Reminder, book: string | undefined): string =>
    [
      scheduleSummary(reminder.schedule, scheduleWords(), ctx.locale),
      // A one-off's schedule already names its moment; a repeating one names its next.
      reminder.schedule.kind === "once"
        ? reminder.enabled && !reminder.nextAt
          ? t("past")
          : null
        : reminder.enabled && reminder.nextAt
          ? t("next", { at: momentLabel(reminder.nextAt, ctx.locale) })
          : null,
      reminder.enabled ? null : t("off"),
      reminder.alarm ? t("alarm") : null,
      book ? t("forBook", { title: book }) : null,
      setBy(reminder),
    ]
      .filter(Boolean)
      .join(t("separator"));

  const readDevice = async (): Promise<DeviceSettings> => {
    const entries = await Promise.all(
      (Object.entries(DEVICE_SETTINGS) as [DeviceSetting, string][]).map(
        async ([key, path]) => [key, (await settings.queries.read(path)).value] as const,
      ),
    );
    const read = Object.fromEntries(entries) as Record<DeviceSetting, unknown>;
    return {
      receive: read.receive === true,
      reading: read.reading === true,
      daily: read.daily === true,
      weekly: read.weekly === true,
      idle: read.idle === true,
      time: typeof read.time === "string" ? read.time : "20:00",
    };
  };

  /** Re-render the page when anything it shows may have changed. */
  const live = (build: () => Promise<PluginView>) => ({
    subscribe(channel: PluginViewChannel): PluginDisposable {
      let active = true,
        revision = 0,
        running: Promise<void> = Promise.resolve();
      /**
       * Republishes in order. The returned promise keeps the event's reaction
       * lease alive until this publish lands; the host ends it once the
       * observer's callback settles.
       */
      const publish = (event?: Parameters<PluginContext["withEvent"]>[0]): Promise<void> => {
        if (!active) return running;
        running = running.then(async () => {
          if (!active) return;
          try {
            const reaction = ctx.withEvent(event);
            const view = await build();
            if (active) await reaction.services.ui.publishView(channel, { revision: ++revision, view });
          } catch {
            await warn("reminders.publish-failed");
          }
        });
        return running;
      };
      const subscriptions = [
        reminders.events.observeInvalidation((_change, event) => publish(event)),
        delivery.observe((_change, event) => publish(event)),
        settings.queries.observe({ section: "general" }, (_observation, event) => publish(event)),
      ];
      return {
        dispose() {
          if (!active) return;
          active = false;
          for (const subscription of subscriptions) subscription.dispose();
        },
      };
    },
  });

  // ─── The editor ───────────────────────────────────────────────────────────

  const editorFields = (form: ReminderForm): PluginFormField[] => {
    const values = formValues(form);
    return [
      {
        id: "title",
        kind: "text",
        label: t("fieldTitle"),
        value: form.title,
        placeholder: t("fieldTitlePlaceholder"),
        maxLength: TITLE_MAX,
      },
      { id: "note", kind: "textarea", label: t("fieldNote"), value: form.note, rows: 2, maxLength: NOTE_MAX },
      {
        id: "repeat",
        kind: "choice",
        label: t("fieldRepeat"),
        value: form.repeat,
        options: [
          { value: "once", label: t("repeatOnce") },
          { value: "daily", label: t("repeatDaily") },
          { value: "weekly", label: t("repeatWeekly") },
        ],
      },
      {
        id: "date",
        kind: "date",
        label: t("fieldDate"),
        value: form.date,
        visibleWhen: { field: "repeat", equals: "once" },
      },
      {
        id: "weekdays",
        kind: "multiChoice",
        label: t("fieldWeekdays"),
        value: values.weekdays as string[],
        options: weekdayOrder(ctx.locale).map((day) => ({ value: String(day), label: weekdayName(day, ctx.locale) })),
        minSelected: 1,
        visibleWhen: { field: "repeat", equals: "weekly" },
      },
      { id: "time", kind: "time", label: t("fieldTime"), value: form.time, minuteStep: 1 },
      {
        id: "alarm",
        kind: "checkbox",
        label: t("fieldAlarm"),
        description: t("fieldAlarmDescription"),
        value: form.alarm,
      },
    ];
  };

  const editor = (previous?: Reminder): PluginView => ({
    kind: "form",
    title: previous ? t("editorEditTitle") : t("editorNewTitle"),
    submitLabel: t("save"),
    fields: editorFields(previous ? formFromReminder(previous) : newReminderForm()),
    onSubmit: async (values: PluginFormValues): Promise<PluginViewResult> => {
      const checked = fieldsFromForm(formFromValues(values, previous?.bookId));
      if ("error" in checked) {
        const { field, text } = EDITOR_ERRORS[checked.error];
        return { fieldErrors: { [field]: t(text) } };
      }
      if (previous) await commands.update(previous.id, checked.fields, asReader);
      else await commands.create(checked.fields, asReader);
      await askToNotify();
      return { view: await root(), navigation: "reset", toast: t("reminderSaved") };
    },
  });

  // ─── One reminder ─────────────────────────────────────────────────────────

  const detailContent = async (id: string): Promise<PluginView> => {
    const reminder = await reminders.queries.get(id);
    if (!reminder) return { kind: "blocks", title: t("title"), blocks: [{ kind: "text", text: t("reminderGone") }] };
    const book = await bookTitle(reminder.bookId);
    const rows = [
      {
        label: t("scheduleRow"),
        value: [scheduleSummary(reminder.schedule, scheduleWords(), ctx.locale), reminder.alarm ? t("alarm") : null]
          .filter(Boolean)
          .join(t("separator")),
      },
      ...(reminder.schedule.kind === "weekly" && reminder.enabled && reminder.nextAt
        ? [{ label: t("nextRow"), value: momentLabel(reminder.nextAt, ctx.locale) }]
        : []),
      ...(book ? [{ label: t("bookRow"), value: book }] : []),
      ...(reminder.note ? [{ label: t("fieldNote"), value: reminder.note }] : []),
    ];
    const author = setBy(reminder);
    return {
      kind: "detail",
      title: reminder.title,
      content: [
        {
          kind: "form",
          submitMode: "change",
          fields: [
            {
              id: "enabled",
              kind: "toggle",
              label: t("enabledField"),
              description: t("enabledFieldDescription"),
              value: reminder.enabled,
            },
          ],
          onSubmit: async (values) => {
            await commands.setEnabled(reminder.id, values.enabled === true, asReader);
            return null;
          },
        },
        { kind: "keyValue", layout: "inline", rows },
        ...(author ? [{ kind: "text" as const, variant: "caption" as const, text: author }] : []),
      ],
      actions: [
        {
          id: "edit",
          label: t("edit"),
          icon: "pencil-simple",
          priority: "primary",
          run: async () => {
            const current = await reminders.queries.get(reminder.id);
            if (!current) return { toast: t("reminderGone") };
            return { view: editor(current) };
          },
        },
        {
          id: "delete",
          label: t("deleteReminder"),
          icon: "trash",
          variant: "danger",
          run: async () => {
            await commands.remove(reminder.id, asReader);
            return { view: await root(), navigation: "reset", toast: t("reminderDeleted") };
          },
        },
      ],
    };
  };

  const detail = async (id: string): Promise<PluginView> => ({
    ...(await detailContent(id)),
    live: live(() => detailContent(id)),
  });

  // ─── The page ─────────────────────────────────────────────────────────────

  const missedSection = async (): Promise<PluginBlock[]> => {
    const missed = await delivery.missed();
    if (missed.length === 0) return [];
    return [
      {
        kind: "section",
        title: t("missedTitle"),
        description: t("missedDescription"),
        actions: [
          {
            id: "clear-missed",
            label: t("missedClear"),
            variant: "ghost",
            run: async () => {
              await delivery.clearMissed();
              return null;
            },
          },
        ],
        blocks: [
          {
            kind: "list",
            items: missed.map((entry) => ({
              id: `${entry.reminderId}:${entry.at}`,
              title: entry.title,
              subtitle: momentLabel(entry.at, ctx.locale),
            })),
          },
        ],
      },
    ];
  };

  /** The reminders, or why the store could not give them; read once per page. */
  type ListRead = { list: Reminder[] } | { error: unknown };

  type Section = Extract<PluginBlock, { kind: "section" }>;

  const remindersSection = async (read: ListRead): Promise<Section> => {
    if ("error" in read) {
      await warn("reminders.list-failed");
      return { kind: "section", title: t("listTitle"), blocks: [{ kind: "error", code: errorCode(read.error) }] };
    }
    const { list } = read;
    // The host's limit counts every reminder still to ring: all but a past one-off.
    const now = Date.now();
    const full =
      list.filter((reminder) => reminder.schedule.kind !== "once" || Date.parse(reminder.schedule.at) > now).length >=
      REMINDERS_MAX;
    const books = new Map(
      await Promise.all(
        [...new Set(list.map((reminder) => reminder.bookId).filter((id): id is string => !!id))].map(
          async (id) => [id, await bookTitle(id)] as const,
        ),
      ),
    );
    const create: PluginAction = {
      id: "new",
      label: t("newReminder"),
      icon: "plus",
      priority: "primary",
      disabled: full,
      run: () => ({ view: editor() }),
    };
    const items: PluginListItem[] = list.map((reminder) => ({
      id: reminder.id,
      title: reminder.title,
      subtitle: details(reminder, reminder.bookId ? books.get(reminder.bookId) : undefined),
      icon: reminder.alarm ? "alarm" : "bell",
      onSelect: async () => ({ view: await detail(reminder.id) }),
    }));
    return {
      kind: "section",
      title: t("listTitle"),
      description: full ? t("full", { max: REMINDERS_MAX }) : undefined,
      actions: [create],
      blocks: [list.length === 0 ? { kind: "text", text: t("emptyList"), tone: "muted" } : { kind: "list", items }],
    };
  };

  /** Turning on anything that notifies asks for the permission to notify while the OS still can. */
  const writeDevice = async (changes: { path: string; value: boolean | string }[]) => {
    if (changes.length === 0) return;
    await settings.commands.update(changes);
    if (changes.some((change) => change.value === true)) await askToNotify();
  };

  const changedSettings = (values: PluginFormValues, current: DeviceSettings, keys: readonly DeviceSetting[]) =>
    keys
      .filter((key) => values[key] !== undefined && values[key] !== current[key])
      .map((key) => ({ path: DEVICE_SETTINGS[key], value: values[key] as boolean | string }));

  const readingSection = (device: DeviceSettings): PluginBlock => {
    const shown = { field: "reading", equals: "true" };
    const toggle = (id: DeviceSetting, label: StringKey, description?: StringKey, extra = {}): PluginFormField => ({
      id,
      kind: "toggle",
      label: t(label),
      description: description && t(description),
      value: device[id] as boolean,
      ...extra,
    });
    return {
      kind: "section",
      title: t("readingTitle"),
      description: t("readingDescription"),
      blocks: [
        {
          kind: "form",
          submitMode: "change",
          fields: [
            toggle("reading", "readingEnabledTitle"),
            toggle("daily", "readingDailyTitle", "readingDailyDescription", { visibleWhen: shown }),
            toggle("weekly", "readingWeeklyTitle", "readingWeeklyDescription", { visibleWhen: shown }),
            toggle("idle", "readingIdleTitle", "readingIdleDescription", { visibleWhen: shown }),
            {
              id: "time",
              kind: "time",
              label: t("readingTimeTitle"),
              value: device.time,
              minuteStep: 5,
              visibleWhen: shown,
            },
          ],
          onSubmit: async (values) => {
            await writeDevice(changedSettings(values, device, ["reading", "daily", "weekly", "idle", "time"]));
            return null;
          },
        },
      ],
    };
  };

  /** Why something does not reach this device, with the way to change it while the OS still asks. */
  const notice = (text: StringKey, allow?: PluginAction): PluginBlock => ({
    kind: "group",
    gap: "tight",
    blocks: [
      { kind: "text", text: t(text) },
      ...(allow ? [{ kind: "actions" as const, align: "start" as const, actions: [allow] }] : []),
    ],
  });

  /** First on the page, since nothing on it works without: the permission to notify, once something here would. */
  const notificationNotice = (device: DeviceSettings, permission: Permission): PluginBlock[] => {
    const notifies = device.receive || (device.reading && (device.daily || device.weekly || device.idle));
    if (!notifies) return [];
    if (permission === "denied") return [notice("permissionDenied")];
    if (permission !== "prompt") return [];
    return [
      notice("permissionPrompt", {
        id: "allow-notifications",
        label: t("permissionAllow"),
        variant: "outline",
        run: async () => {
          await delivery.requestPermission();
          return null;
        },
      }),
    ];
  };

  /** Whether the reminders above ring here, and, once one would ring as an alarm, whether it may. */
  const ringingBlocks = (
    device: DeviceSettings,
    alarmPermission: AlarmPermission,
    hasAlarms: boolean,
  ): PluginBlock[] => {
    const blocks: PluginBlock[] = [
      {
        kind: "form",
        submitMode: "change",
        fields: [
          {
            id: "receive",
            kind: "toggle",
            label: t("receiveTitle"),
            description: t("receiveDescription"),
            value: device.receive,
          },
        ],
        onSubmit: async (values) => {
          await writeDevice(changedSettings(values, device, ["receive"]));
          return null;
        },
      },
    ];
    if (device.receive && hasAlarms && alarmPermission === "prompt")
      blocks.push(
        notice("alarmsPrompt", {
          id: "allow-alarms",
          label: t("alarmsAllow"),
          variant: "outline",
          run: async () => {
            await delivery.requestAlarmPermission();
            return null;
          },
        }),
      );
    if (device.receive && hasAlarms && alarmPermission === "denied") blocks.push(notice("alarmsDenied"));
    return blocks;
  };

  /**
   * This device's part: its settings and what the OS allows. Any of them
   * unreadable puts one error in their place; the reminders stay usable.
   */
  const readDeviceState = async () => {
    const [device, permission, alarmPermission] = await Promise.all([
      readDevice().catch(async (error: unknown) => {
        await warn("reminders.settings-read-failed");
        throw error;
      }),
      delivery.permission().catch(async (error: unknown) => {
        await warn("reminders.permission-read-failed");
        throw error;
      }),
      delivery.alarmPermission().catch(async (error: unknown) => {
        await warn("reminders.alarm-permission-read-failed");
        throw error;
      }),
    ]);
    return { device, permission, alarmPermission };
  };

  const page = async (): Promise<PluginView> => {
    const reading: Promise<ListRead> = reminders.queries.list().then(
      (list) => ({ list }),
      (error: unknown) => ({ error }),
    );
    const [listRead, reminderBlock, missed, deviceState] = await Promise.all([
      reading,
      reading.then(remindersSection),
      missedSection().catch(async (error: unknown) => {
        await warn("reminders.missed-failed");
        return [{ kind: "error", code: errorCode(error) } as PluginBlock];
      }),
      readDeviceState().catch((error: unknown) => ({ error: errorCode(error) })),
    ]);
    // An unreadable list has no alarms to ask about; the section above says why.
    const hasAlarms = "list" in listRead && listRead.list.some((reminder) => reminder.enabled && reminder.alarm);
    return {
      kind: "detail",
      title: t("title"),
      content: [
        ...("error" in deviceState ? [] : notificationNotice(deviceState.device, deviceState.permission)),
        ...missed,
        "error" in deviceState
          ? reminderBlock
          : {
              ...reminderBlock,
              gap: "relaxed" as const,
              blocks: [
                ...reminderBlock.blocks,
                ...ringingBlocks(deviceState.device, deviceState.alarmPermission, hasAlarms),
              ],
            },
        "error" in deviceState
          ? { kind: "error" as const, code: deviceState.error }
          : readingSection(deviceState.device),
      ],
    };
  };

  const root = async (): Promise<PluginView> => ({ ...(await page()), live: live(page) });

  return { root };
}
