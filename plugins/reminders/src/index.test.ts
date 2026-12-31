import { expect, test } from "bun:test";
import type {
  PluginAction,
  PluginBlock,
  PluginCommand,
  PluginContext,
  PluginFormView,
  PluginListView,
  PluginToolDefinition,
  PluginView,
  PluginViewResult,
} from "@read-aware/plugin-types";
import manifest from "../manifest.json";
import plugin from "./index";
import type { Reminder, ReminderFields } from "./schedule";
import { STRINGS } from "./strings";
import { DEVICE_SETTINGS } from "./views";
import { createLiveView } from "../../../apps/web/src/features/plugins/runtime/plugin-live-view";

/** The app's translation tags; `en` is each bundle's `default`. */
const LOCALES = ["zh-Hans", "zh-Hant", "ja", "ru", "fr", "de", "es", "ko", "pt-BR", "it", "tr"];

type Handler = (value: unknown, delivery?: unknown) => unknown;
type Write = { op: string; args: unknown[] };

function fixture(options: { reminders?: Reminder[]; failSettings?: boolean } = {}) {
  const reminders = new Map((options.reminders ?? []).map((reminder) => [reminder.id, reminder]));
  const settings: Record<string, unknown> = {
    [DEVICE_SETTINGS.receive]: true,
    [DEVICE_SETTINGS.reading]: false,
    [DEVICE_SETTINGS.daily]: true,
    [DEVICE_SETTINGS.weekly]: true,
    [DEVICE_SETTINGS.idle]: true,
    [DEVICE_SETTINGS.time]: "20:00",
  };
  const state = {
    permission: "granted" as "granted" | "denied" | "prompt",
    alarmPermission: "unsupported" as "granted" | "denied" | "prompt" | "unsupported",
    missed: [] as { reminderId: string; title: string; at: string }[],
    requestFails: false,
    permissionFails: false,
    listReads: 0,
  };
  const writes: Write[] = [],
    settingWrites: { path: string; value: unknown }[][] = [],
    requests: string[] = [],
    logs: unknown[] = [],
    published: PluginView[] = [],
    commands: PluginCommand[] = [],
    tools: PluginToolDefinition[] = [];
  const observers: Record<"reminders" | "delivery" | "settings", { handler: Handler; disposed: boolean }[]> = {
    reminders: [],
    delivery: [],
    settings: [],
  };
  const observe = (kind: keyof typeof observers) => (handler: Handler) => {
    const observer = { handler, disposed: false };
    observers[kind].push(observer);
    return {
      dispose() {
        observer.disposed = true;
      },
    };
  };
  let page: { view(): PluginView | Promise<PluginView> } | undefined;
  let sequence = 0;
  const now = new Date().toISOString();
  const store = (id: string, fields: ReminderFields, origin: string): Reminder => {
    const reminder: Reminder = {
      ...fields,
      id,
      enabled: reminders.get(id)?.enabled ?? true,
      origin: origin as Reminder["origin"],
      createdAt: reminders.get(id)?.createdAt ?? now,
      updatedAt: now,
    };
    reminders.set(id, reminder);
    return reminder;
  };
  const originOf = (options: unknown) => ((options as { as?: string } | undefined)?.as === "agent" ? "agent" : "user");
  const ctx = {
    locale: "en-US",
    contributions: {
      settingsPage: {
        register(value: typeof page) {
          page = value;
        },
      },
      commands: {
        register(command: PluginCommand) {
          commands.push(command);
        },
      },
      agentTools: {
        register(tool: PluginToolDefinition) {
          tools.push(tool);
        },
      },
    },
    domains: {
      reminders: {
        queries: {
          async list() {
            state.listReads++;
            return [...reminders.values()];
          },
          async get(id: string) {
            return reminders.get(id) ?? null;
          },
        },
        commands: {
          async create(fields: ReminderFields, options?: unknown) {
            writes.push({ op: "create", args: [fields, options] });
            return store(`r${++sequence}`, fields, originOf(options));
          },
          async update(id: string, fields: ReminderFields, options?: unknown) {
            writes.push({ op: "update", args: [id, fields, options] });
            return store(id, fields, originOf(options));
          },
          async setEnabled(id: string, enabled: boolean, options?: unknown) {
            writes.push({ op: "setEnabled", args: [id, enabled, options] });
            reminders.set(id, { ...reminders.get(id)!, enabled });
          },
          async remove(id: string, options?: unknown) {
            writes.push({ op: "remove", args: [id, options] });
            reminders.delete(id);
          },
        },
        events: { observeInvalidation: observe("reminders") },
      },
      settings: {
        queries: {
          async read(path: string) {
            if (options.failSettings) throw { code: "settings/denied" };
            return { path, value: settings[path], target: { kind: "global" } };
          },
          observe: (_query: unknown, handler: Handler) => observe("settings")(handler),
        },
        commands: {
          async update(changes: { path: string; value: unknown }[]) {
            settingWrites.push(changes);
            for (const change of changes) settings[change.path] = change.value;
            return { changed: changes };
          },
        },
      },
      library: {
        queries: {
          books: {
            async get(id: string) {
              return id === "b1" ? { id, title: "Middlemarch" } : null;
            },
          },
        },
      },
    },
    services: {
      reminderDelivery: {
        async permission() {
          if (state.permissionFails) throw { code: "reminders/permission-unavailable" };
          return state.permission;
        },
        async requestPermission() {
          requests.push("notify");
          if (state.requestFails) throw new Error("bridge gone");
          if (state.permission === "prompt") state.permission = "granted";
          return state.permission;
        },
        async alarmPermission() {
          return state.alarmPermission;
        },
        async requestAlarmPermission() {
          requests.push("alarm");
          return state.alarmPermission;
        },
        async missed() {
          return state.missed;
        },
        async clearMissed() {
          state.missed = [];
          requests.push("clear");
        },
        observe: observe("delivery"),
      },
      ui: {
        async publishView(_channel: unknown, update: { revision: number; view: PluginView }) {
          published.push(update.view);
          return { status: "applied" };
        },
      },
      logging: {
        async write(entry: unknown) {
          logs.push(entry);
          return { status: "accepted" };
        },
      },
    },
  } as unknown as PluginContext;
  (ctx as Record<"withEvent", unknown>).withEvent = () => ctx;
  ctx.services.ui.liveView = createLiveView(() => ctx.services.ui.publishView);
  return {
    ctx,
    state,
    settings,
    reminders,
    writes,
    settingWrites,
    requests,
    logs,
    published,
    observers,
    commands,
    tools,
    async root() {
      return page!.view();
    },
    tool(name: string) {
      return tools.find((tool) => tool.name === name)!;
    },
  };
}

const stored = (overrides: Partial<Reminder> = {}): Reminder => ({
  id: "r-read",
  title: "Read before bed",
  schedule: { kind: "weekly", time: "21:00", weekdays: [1, 3] },
  alarm: false,
  enabled: true,
  origin: "user",
  createdAt: "2030-01-01T00:00:00.000Z",
  updatedAt: "2030-01-01T00:00:00.000Z",
  nextAt: "2030-01-07T13:00:00.000Z",
  ...overrides,
});

// ─── View helpers ─────────────────────────────────────────────────────────────

function last<T>(items: readonly T[]): T {
  return items[items.length - 1]!;
}

function blocksOf(view: PluginView | PluginBlock): PluginBlock[] {
  if (view.kind === "detail") return view.content;
  if (view.kind === "blocks" || view.kind === "section" || view.kind === "group") return view.blocks;
  return [];
}

/** Every block, depth first. */
function allBlocks(view: PluginView | PluginBlock): PluginBlock[] {
  return blocksOf(view).flatMap((block) => [block, ...allBlocks(block)]);
}

function section(view: PluginView, title: string) {
  const found = allBlocks(view).find((block) => block.kind === "section" && block.title === title);
  if (!found || found.kind !== "section") throw new Error(`No section ${title}`);
  return found;
}

function list(view: PluginView | PluginBlock): PluginListView {
  const found = allBlocks(view).find((block) => block.kind === "list");
  if (!found || found.kind !== "list") throw new Error("No list");
  return found;
}

function form(view: PluginView | PluginBlock, fieldId: string): PluginFormView {
  const found = (view.kind === "form" ? [view] : allBlocks(view)).find(
    (block) => block.kind === "form" && block.fields.some((field) => field.id === fieldId),
  );
  if (!found || found.kind !== "form") throw new Error(`No form with ${fieldId}`);
  return found;
}

function action(view: PluginView | PluginBlock, id: string): PluginAction {
  const actions = [
    ...(view.kind === "detail" ? (view.actions ?? []) : []),
    ...[...(view.kind === "section" ? [view] : []), ...allBlocks(view)].flatMap((block) =>
      block.kind === "actions" || block.kind === "section" ? (block.actions ?? []) : [],
    ),
  ];
  const found = actions.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`No action ${id}`);
  return found;
}

function texts(view: PluginView): string[] {
  return allBlocks(view).flatMap((block) =>
    block.kind === "heading" ? [block.text, block.caption ?? ""] : block.kind === "text" ? [block.text] : [],
  );
}

async function opened(result: PluginViewResult | Promise<PluginViewResult>): Promise<PluginView> {
  const settled = await result;
  if (!settled?.view) throw new Error("Expected a view");
  return settled.view;
}

function values(view: PluginFormView) {
  return Object.fromEntries(view.fields.map((field) => [field.id, "value" in field ? field.value : undefined]));
}

// ─── The page ─────────────────────────────────────────────────────────────────

test("the page lists each reminder with its schedule, state, book and who set it", async () => {
  const f = fixture({
    reminders: [
      stored(),
      stored({
        id: "r-agent",
        title: "Finish chapter",
        origin: "agent",
        enabled: false,
        alarm: true,
        bookId: "b1",
      }),
      stored({ id: "r-plugin", title: "Feed digest", origin: "plugin:rss-reader" }),
    ],
  });
  await plugin.activate(f.ctx);
  const items = list(section(await f.root(), "Your reminders")).items;
  expect(items.map((item) => item.title)).toEqual(["Read before bed", "Finish chapter", "Feed digest"]);
  expect(items[0]!.subtitle).toStartWith("Mon, Wed at 9:00 PM · next ");
  expect(items[1]!.subtitle).toBe("Mon, Wed at 9:00 PM · off · alarm · for Middlemarch · set by the Agent");
  expect(items[1]!.icon).toBe("alarm");
  expect(items[2]!.subtitle).toEndWith("set by a plugin");
});

test("with no reminders the page explains itself, and New reminder heads the section", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const root = await f.root();
  const reminders = section(root, "Your reminders");
  expect(texts(root)).toContain("No reminders yet. Set a time to read, or ask the Agent to remind you.");
  expect(reminders.actions?.map((entry) => entry.id)).toEqual(["new"]);
  expect(reminders.actions?.[0]?.disabled).toBe(false);
});

test("at the limit of reminders still to ring, New reminder is unavailable and the section says why", async () => {
  const f = fixture({
    reminders: Array.from({ length: 64 }, (_, index) => stored({ id: `r${index}` })),
  });
  await plugin.activate(f.ctx);
  const reminders = section(await f.root(), "Your reminders");
  expect(reminders.actions?.[0]?.disabled).toBe(true);
  expect(reminders.description).toBe("Reminder limit reached (64). Delete one to add another.");
});

test("a new reminder is created as the reader's act, asks to notify, and the page returns to the list", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const editor = await opened(action(await f.root(), "new").run());
  if (editor.kind !== "form") throw new Error("Expected the editor form");
  expect(editor.title).toBe("New reminder");
  expect(editor.fields.map((field) => field.kind)).toEqual([
    "text",
    "textarea",
    "choice",
    "date",
    "multiChoice",
    "time",
    "checkbox",
  ]);
  const tomorrow = new Date(Date.now() + 24 * 3600_000);
  const date = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
  const result = await editor.onSubmit({ ...values(editor), title: "Read", date, time: "08:15", alarm: true });
  expect(result).toMatchObject({ navigation: "reset", toast: "Reminder saved" });
  expect(f.writes).toEqual([
    {
      op: "create",
      args: [
        {
          title: "Read",
          alarm: true,
          schedule: { kind: "once", at: new Date(`${date}T08:15`).toISOString() },
        },
        { as: "reader" },
      ],
    },
  ]);
  expect(f.requests).toEqual(["notify"]);
});

test("a reminder stays saved when asking to notify fails, and the failure is logged", async () => {
  const f = fixture();
  f.state.requestFails = true;
  await plugin.activate(f.ctx);
  const editor = await opened(action(await f.root(), "new").run());
  if (editor.kind !== "form") throw new Error("Expected the editor form");
  const result = await editor.onSubmit({ ...values(editor), title: "Read", repeat: "daily", time: "08:15" });
  expect(result).toMatchObject({ navigation: "reset", toast: "Reminder saved" });
  expect(f.writes.map((write) => write.op)).toEqual(["create"]);
  expect(f.requests).toEqual(["notify"]);
  expect(f.logs).toEqual([{ level: "warn", event: "reminders.permission-request-failed" }]);
});

test("the editor reports what to fix under its field and writes nothing", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const editor = (await opened(action(await f.root(), "new").run())) as PluginFormView;
  expect(await editor.onSubmit({ ...values(editor), title: " " })).toEqual({
    fieldErrors: { title: "Give the reminder a title." },
  });
  expect(await editor.onSubmit({ ...values(editor), title: "Read", date: "2000-01-01" })).toEqual({
    fieldErrors: { time: "Pick a time that is still ahead." },
  });
  expect(f.writes).toEqual([]);
});

test("weekdays and the date show only for the repeat that uses them, the days in the locale's week order", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const editor = (await opened(action(await f.root(), "new").run())) as PluginFormView;
  const field = (id: string) => editor.fields.find((candidate) => candidate.id === id)!;
  expect(field("date").visibleWhen).toEqual({ field: "repeat", equals: "once" });
  const weekdays = field("weekdays");
  if (weekdays.kind !== "multiChoice") throw new Error("Expected weekdays");
  expect(weekdays.visibleWhen).toEqual({ field: "repeat", equals: "weekly" });
  expect(weekdays.minSelected).toBe(1);
  expect(weekdays.options.map((option) => option.label)).toEqual(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
});

test("a reminder's detail turns it on and off, edits it keeping its book, and deletes it, all as the reader", async () => {
  const f = fixture({ reminders: [stored({ bookId: "b1", note: "Chapter 3" })] });
  await plugin.activate(f.ctx);
  const detail = await opened(list(section(await f.root(), "Your reminders")).items[0]!.onSelect!());
  expect(detail.title).toBe("Read before bed");
  const rows = allBlocks(detail).find((block) => block.kind === "keyValue");
  expect(rows?.kind === "keyValue" && rows.rows.map((row) => row.label)).toEqual(["When", "Next", "Book", "Note"]);

  await form(detail, "enabled").onSubmit({ enabled: false });
  expect(last(f.writes)).toEqual({ op: "setEnabled", args: ["r-read", false, { as: "reader" }] });

  const editor = await opened(action(detail, "edit").run());
  if (editor.kind !== "form") throw new Error("Expected the editor");
  expect(editor.title).toBe("Edit reminder");
  expect(values(editor)).toMatchObject({ title: "Read before bed", repeat: "weekly", weekdays: ["1", "3"] });
  await editor.onSubmit({ ...values(editor), title: "Read after dinner" });
  expect(last(f.writes)).toEqual({
    op: "update",
    args: [
      "r-read",
      {
        title: "Read after dinner",
        note: "Chapter 3",
        alarm: false,
        bookId: "b1",
        schedule: { kind: "weekly", time: "21:00", weekdays: [1, 3] },
      },
      { as: "reader" },
    ],
  });

  const deleted = await action(detail, "delete").run();
  expect(deleted).toMatchObject({ navigation: "reset", toast: "Reminder deleted" });
  expect(last(f.writes)).toEqual({ op: "remove", args: ["r-read", { as: "reader" }] });
});

test("a reminder removed elsewhere reads as gone, and Edit on it changes nothing", async () => {
  const f = fixture({ reminders: [stored()] });
  await plugin.activate(f.ctx);
  const detail = await opened(list(section(await f.root(), "Your reminders")).items[0]!.onSelect!());
  f.reminders.clear();
  expect(await action(detail, "edit").run()).toEqual({ toast: "This reminder no longer exists." });
  const live = await detail.live!.subscribe({ id: "c" });
  last(f.observers.reminders)!.handler({});
  await Bun.sleep(0);
  await Bun.sleep(0);
  expect(texts(last(f.published))).toEqual(["This reminder no longer exists."]);
  live.dispose();
});

test("what this device missed is listed above the reminders and can be cleared", async () => {
  const f = fixture();
  f.state.missed = [{ reminderId: "r1", title: "Stretch", at: "2030-01-06T08:00:00.000Z" }];
  await plugin.activate(f.ctx);
  const root = await f.root();
  const missed = section(root, "Missed on this device");
  expect(list(missed).items.map((item) => item.title)).toEqual(["Stretch"]);
  if (root.kind !== "detail") throw new Error("Expected the page");
  const order = root.content.flatMap((block) => (block.kind === "section" ? [block.title] : []));
  expect(order.indexOf("Missed on this device")).toBeLessThan(order.indexOf("Your reminders"));
  await action(missed, "clear-missed").run();
  expect(f.requests).toEqual(["clear"]);
  const after = await f.root();
  expect(() => section(after, "Missed on this device")).toThrow();
});

// ─── What reaches this device ──────────────────────────────────────────────────────────────

test("turning ringing on writes the device setting and asks to notify while the OS still can", async () => {
  const f = fixture();
  f.settings[DEVICE_SETTINGS.receive] = false;
  f.state.permission = "prompt";
  await plugin.activate(f.ctx);
  const device = section(await f.root(), "Your reminders");
  await form(device, "receive").onSubmit({ receive: true });
  expect(f.settingWrites).toEqual([[{ path: "general.receiveReminders", value: true }]]);
  expect(f.requests).toEqual(["notify"]);
  await form(device, "receive").onSubmit({ receive: false });
  expect(f.requests).toEqual(["notify"]);
});

test("the permission rows appear only when something here would notify or ring", async () => {
  const f = fixture({ reminders: [stored({ alarm: true })] });
  f.state.permission = "prompt";
  f.state.alarmPermission = "prompt";
  await plugin.activate(f.ctx);
  const page = await f.root();
  expect(texts(page)).toContain(
    "Reminders and reading notifications reach you only once ReadAware may show notifications on this device.",
  );
  await action(page, "allow-notifications").run();
  await action(section(page, "Your reminders"), "allow-alarms").run();
  expect(f.requests).toEqual(["notify", "alarm"]);

  f.state.permission = "denied";
  f.state.alarmPermission = "denied";
  const shown = texts(await f.root());
  expect(shown).toContain(
    "Notifications for ReadAware are off in system settings, so neither reminders nor reading notifications can reach you here.",
  );
  expect(shown).toContain(
    "Alarms for ReadAware are off in system settings, so alarm reminders ring as ordinary notifications here.",
  );

  f.settings[DEVICE_SETTINGS.receive] = false;
  const silent = await f.root();
  expect(texts(silent).some((text) => text.includes("off in system settings"))).toBe(false);
  expect(() => action(silent, "allow-alarms")).toThrow();
});

test("reading notifications write only what changed, and the kinds and time hide while they are off", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const reading = form(section(await f.root(), "Reading notifications"), "reading");
  expect(reading.fields.map((field) => [field.id, field.visibleWhen?.field ?? null])).toEqual([
    ["reading", null],
    ["daily", "reading"],
    ["weekly", "reading"],
    ["idle", "reading"],
    ["time", "reading"],
  ]);
  const time = reading.fields.find((field) => field.id === "time");
  expect(time?.kind === "time" && time.minuteStep).toBe(5);
  await reading.onSubmit({ ...values(reading), reading: true });
  expect(f.settingWrites).toEqual([[{ path: "general.readingNotifications", value: true }]]);
  expect(f.requests).toEqual(["notify"]);
});

test("a failed settings read shows an error in place of the device sections while reminders stay usable", async () => {
  const f = fixture({ reminders: [stored()], failSettings: true });
  await plugin.activate(f.ctx);
  const root = await f.root();
  expect(allBlocks(root).some((block) => block.kind === "error" && block.code === "settings/denied")).toBe(true);
  expect(list(section(root, "Your reminders")).items).toHaveLength(1);
  expect(() => form(root, "receive")).toThrow();
  expect(() => section(root, "Reading notifications")).toThrow();
});

test("a notification permission the device cannot read shows an error in place of the device sections while reminders stay usable", async () => {
  const f = fixture({ reminders: [stored()] });
  f.state.permissionFails = true;
  await plugin.activate(f.ctx);
  const root = await f.root();
  expect(
    allBlocks(root).some((block) => block.kind === "error" && block.code === "reminders/permission-unavailable"),
  ).toBe(true);
  expect(list(section(root, "Your reminders")).items).toHaveLength(1);
  expect(() => form(root, "receive")).toThrow();
  expect(() => section(root, "Reading notifications")).toThrow();
});

test("the page reads the reminders once each time it is built", async () => {
  const f = fixture({ reminders: [stored({ alarm: true })] });
  f.state.alarmPermission = "prompt";
  await plugin.activate(f.ctx);
  const root = await f.root();
  expect(f.state.listReads).toBe(1);
  // The one read still decides whether the alarm permission matters here.
  expect(() => action(section(root, "Your reminders"), "allow-alarms")).not.toThrow();
});

test("the page republishes after reminder, delivery and settings changes, and stops once disposed", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const root = await f.root();
  const subscription = (await root.live!.subscribe({ id: "c" })) as { dispose(): void };
  for (const kind of ["reminders", "delivery", "settings"] as const) {
    f.reminders.set(`r-${kind}`, stored({ id: `r-${kind}`, title: kind }));
    // The callback settles only once the page is published, which keeps the
    // host's reaction lease alive for the publish.
    await last(f.observers[kind])!.handler({});
    expect(last(list(section(last(f.published), "Your reminders")).items).title).toBe(kind);
  }
  subscription.dispose();
  for (const kind of ["reminders", "delivery", "settings"] as const)
    expect(f.observers[kind].every((observer) => observer.disposed)).toBe(true);
});

// ─── The Agent ────────────────────────────────────────────────────────────────

test("the Agent's tools set, switch and list reminders as its own act", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  expect(f.tools.map((tool) => [tool.name, tool.approval ?? null])).toEqual([
    ["list", null],
    ["set", null],
    ["set_enabled", null],
    ["delete", "required"],
  ]);
  const saved = (await f.tool("set").execute({ title: "Stretch", inMinutes: 20, alarm: true })) as {
    reminder: { id: string; setBy: string; repeat: string };
  };
  expect(saved.reminder).toMatchObject({ setBy: "agent", repeat: "once" });
  expect(f.writes[0]).toMatchObject({ op: "create", args: [{ title: "Stretch", alarm: true }, { as: "agent" }] });

  await f.tool("set").execute({ reminderId: saved.reminder.id, title: "Stretch", repeat: "daily", time: "07:00" });
  expect(f.writes[1]).toMatchObject({
    op: "update",
    args: [saved.reminder.id, { schedule: { kind: "weekly", weekdays: [1, 2, 3, 4, 5, 6, 7] } }, { as: "agent" }],
  });

  await f.tool("set_enabled").execute({ reminderId: saved.reminder.id, enabled: false });
  expect(f.writes[2]).toEqual({ op: "setEnabled", args: [saved.reminder.id, false, { as: "agent" }] });

  const listed = (await f.tool("list").execute({})) as { now: string; timeZone: string; reminders: unknown[] };
  expect(listed.reminders).toHaveLength(1);
  expect(listed.now).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} [A-Z][a-z]{2}$/u);
});

test("the Agent cannot link a book that is not on the shelf or change a reminder that does not exist", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await expect(f.tool("set").execute({ title: "Read", inMinutes: 5, bookId: "missing" })).rejects.toMatchObject({
    code: "reader/book-not-found",
  });
  await expect(f.tool("set").execute({ reminderId: "nope", title: "Read", inMinutes: 5 })).rejects.toMatchObject({
    code: "reminders/not-found",
  });
  await expect(f.tool("set").execute({ title: "Read", time: "8am" })).rejects.toMatchObject({
    code: "reminders/invalid-input",
  });
  await f.tool("set").execute({ title: "Read", inMinutes: 5, bookId: "b1" });
  expect(f.writes).toHaveLength(1);
});

test("the Agent deletes only the reminder whose title the reader approved", async () => {
  const f = fixture({ reminders: [stored()] });
  await plugin.activate(f.ctx);
  await expect(f.tool("delete").execute({ reminderId: "r-read", title: "Something else" })).rejects.toMatchObject({
    code: "reminders/invalid-input",
  });
  expect(f.writes).toEqual([]);
  expect(await f.tool("delete").execute({ reminderId: "r-read", title: "Read before bed" })).toEqual({
    deleted: true,
    reminderId: "r-read",
    title: "Read before bed",
  });
  expect(f.writes).toEqual([{ op: "remove", args: ["r-read", { as: "agent" }] }]);
});

// ─── Language and manifest ────────────────────────────────────────────────────

test("every string has a non-empty translation for each app language", () => {
  for (const [key, bundle] of Object.entries(STRINGS)) {
    for (const locale of LOCALES) {
      const value = (bundle as Record<string, string>)[locale];
      expect(typeof value === "string" && value.trim() !== "", `${key} ${locale}`).toBe(true);
    }
  }
});

test("the manifest names and describes the plugin in each app language and asks to manage reminders", () => {
  expect(Object.keys(manifest.translations).sort()).toEqual([...LOCALES].sort());
  for (const locale of LOCALES) {
    const entry = (manifest.translations as Record<string, { name: string; description: string }>)[locale]!;
    expect(entry.name.trim(), locale).not.toBe("");
    expect(entry.description.trim(), locale).not.toBe("");
  }
  expect(manifest.permissions).toContain("reminders:manage");
  expect([...manifest.settingsAccess.write].sort()).toEqual(Object.values(DEVICE_SETTINGS).sort());
});

test("the page follows the app language after activation", async () => {
  const f = fixture({ reminders: [stored()] });
  await plugin.activate(f.ctx);
  (f.ctx as { locale: string }).locale = "zh-Hans";
  const root = await f.root();
  expect(root.title).toBe("提醒");
  expect(section(root, "我的提醒")).toBeDefined();
  const title = f.commands.find((command) => command.id === "open")!.title;
  if (typeof title === "string") throw new Error("Expected a localized bundle");
  expect(title.translations?.ja).toBe("リマインダー");
});
