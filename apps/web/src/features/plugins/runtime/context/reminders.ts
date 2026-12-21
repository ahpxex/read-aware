import { AppError, normalizeReminderFields, type ProjectionInvalidation, type Reminder } from "@read-aware/core";
import type { PluginRemindersDomain } from "@read-aware/plugin-types";
import { pluginObjectAccessDenied, runFenced } from "@/domain/plugin-object-access";
import {
  assertNoReminderWriteActor,
  createReminderManagerCommands,
  type ReminderManagerCommands,
} from "@/domain/reminders";
import { readingRuntime } from "@/domain/reading-runtime";
import { eventCause, ObservationCauses, stampEventCause } from "@/platform/domain-actor";
import { createLogger } from "@/platform/logger";
import { settled } from "@/platform/write-settlement";
import type { PluginContext } from "@/features/plugins/lib/plugin-types";
import { restricted, restrictSurface } from "../plugin-restricted-surface";
import type { PluginActorKit } from "./kit";

const log = createLogger("plugin-reminders");

/**
 * The reminders domain. The shared domain already limits a plugin to
 * changing its own reminders and to its share of the limit; a plugin that
 * also holds `reminders:manage` (built-in only) gets the domain's manager
 * commands instead, changing any reminder as the reader or the Agent
 * (`{ as }`), and any other plugin passing `as` is refused. This adds the
 * lifecycle rules and, under a current/specified-book grant, narrows it to
 * the granted book's reminders: reads list only those, every write names
 * that book, and invalidations fire only when that view changed (or, for a
 * current-book grant, when the reader moved to another book), so a restricted
 * plugin learns nothing of reminder activity elsewhere.
 */
export function installRemindersDomain(
  kit: PluginActorKit,
  ctx: PluginContext,
  reminders: NonNullable<PluginActorKit["domain"]["reminders"]>,
): void {
  const { lifecycle, objectAccess: policy, currentBook, track, operationActor, permissions } = kit;
  const commands = reminders.commands;

  if (!policy.restricted) {
    const managed =
      commands && permissions.has("reminders:manage")
        ? createReminderManagerCommands(operationActor, lifecycle.signal)
        : undefined;
    /** A manager's write, or this plugin's own (which may not name another actor). */
    const write = <T>(
      operation: string,
      options: unknown,
      asManager: (manager: ReminderManagerCommands) => Promise<T>,
      asPlugin: () => Promise<T>,
    ) => {
      lifecycle.assertActive(`reminders.${operation}`);
      if (managed) return asManager(managed);
      return (async () => {
        assertNoReminderWriteActor(options);
        return asPlugin();
      })();
    };
    ctx.domains.reminders = {
      queries: {
        list: () => lifecycle.read("reminders.list", () => reminders.queries.list()),
        get: (id) => lifecycle.read("reminders.get", () => reminders.queries.get(id)),
      },
      events: {
        observeInvalidation: (handler) => track(() => ({ dispose: reminders.events.observeInvalidation(handler) })),
      },
      ...(commands
        ? {
            commands: {
              create: (input, options) =>
                write(
                  "create",
                  options,
                  (manager) => manager.create(input, options),
                  () => commands.create(input),
                ),
              update: (id, input, options) =>
                write(
                  "update",
                  options,
                  (manager) => manager.update(id, input, options),
                  () => commands.update(id, input),
                ),
              setEnabled: (id, enabled, options) =>
                write(
                  "setEnabled",
                  options,
                  (manager) => manager.setEnabled(id, enabled, options),
                  () => commands.setEnabled(id, enabled),
                ),
              remove: (id, options) =>
                write(
                  "remove",
                  options,
                  (manager) => manager.remove(id, options),
                  () => commands.remove(id),
                ),
            },
          }
        : {}),
    };
    return;
  }

  const grantedBook = () => (policy.grant.mode === "book" ? policy.grant.bookId : currentBook().bookId);
  /** Run against the granted book, fenced so a current-book switch mid-call withholds the result. */
  const run = <T>(operation: string, bookId: string, work: () => Promise<T>, mode: "read" | "write") =>
    runFenced(
      policy.beginBook(bookId, `reminders.${operation}`),
      (access) => {
        if (mode === "read") return lifecycle.read(`reminders.${operation}`, work, access.signal);
        const pending = work();
        lifecycle.trackCleanup(settled(pending));
        return pending;
      },
      { signals: [lifecycle.signal] },
    );
  const ofGrantedBook = (reminder: Reminder | null, bookId: string): reminder is Reminder =>
    !!reminder && reminder.bookId === bookId;
  /** The reminder must belong to the granted book; the domain then checks ownership. */
  const target = async (operation: string, id: string): Promise<string> => {
    const bookId = grantedBook();
    if (!bookId) throw pluginObjectAccessDenied(`reminders.${operation}`);
    const reminder = await run(operation, bookId, () => reminders.queries.get(id), "read");
    if (!ofGrantedBook(reminder, bookId)) throw pluginObjectAccessDenied(`reminders.${operation}`, bookId);
    return bookId;
  };
  /** New fields must name a book inside the grant. */
  const fieldsBook = (operation: string, input: unknown): string => {
    const fields = normalizeReminderFields(input);
    if (!fields.bookId) throw pluginObjectAccessDenied(`reminders.${operation} without a book`);
    policy.assertBook(fields.bookId, `reminders.${operation}`);
    return fields.bookId;
  };

  ctx.domains.reminders = restrictSurface<PluginRemindersDomain>(lifecycle, "domains.reminders", {
    queries: {
      list: restricted.read(async () => {
        const bookId = grantedBook();
        if (!bookId) return [];
        return run(
          "list",
          bookId,
          async () => (await reminders.queries.list()).filter((reminder) => reminder.bookId === bookId),
          "read",
        );
      }),
      get: restricted.read(async (id) => {
        const bookId = grantedBook();
        if (!bookId) return null;
        const reminder = await run("get", bookId, () => reminders.queries.get(id), "read");
        return ofGrantedBook(reminder, bookId) ? reminder : null;
      }),
    },
    commands: commands
      ? {
          create: restricted.command(async (input, options?: unknown) => {
            assertNoReminderWriteActor(options);
            const bookId = fieldsBook("create", input);
            return run("create", bookId, () => commands.create(input), "write");
          }),
          update: restricted.command(async (id, input, options?: unknown) => {
            assertNoReminderWriteActor(options);
            const bookId = await target("update", id);
            if (fieldsBook("update", input) !== bookId) throw pluginObjectAccessDenied("reminders.update", bookId);
            return run("update", bookId, () => commands.update(id, input), "write");
          }),
          setEnabled: restricted.command(async (id, enabled, options?: unknown) => {
            assertNoReminderWriteActor(options);
            const bookId = await target("setEnabled", id);
            return run("setEnabled", bookId, () => commands.setEnabled(id, enabled), "write");
          }),
          remove: restricted.command(async (id, options?: unknown) => {
            assertNoReminderWriteActor(options);
            const bookId = await target("remove", id);
            return run("remove", bookId, () => commands.remove(id), "write");
          }),
        }
      : restricted.absent,
    events: {
      observeInvalidation: restricted.observe(
        (handler: Parameters<PluginRemindersDomain["events"]["observeInvalidation"]>[0]) => {
          if (typeof handler !== "function")
            throw new AppError("ui/invalid-target", "Expected a reminder invalidation callback");
          return () => {
            let stopped = false,
              revision = 0,
              seen: string | undefined,
              queue: Promise<void> = Promise.resolve();
            const causes = new ObservationCauses(operationActor);
            /** The restricted view: the granted book and its reminders. */
            const view = async () => {
              const bookId = grantedBook();
              const visible = bookId
                ? (await reminders.queries.list()).filter((reminder) => reminder.bookId === bookId)
                : [];
              return JSON.stringify([bookId, visible]);
            };
            const check = (source: ProjectionInvalidation["source"], event?: object) => {
              if (event) causes.add(eventCause(event) ? event : stampEventCause({}));
              queue = queue
                .then(async () => {
                  if (stopped || lifecycle.signal.aborted) return;
                  const key = await view();
                  if (stopped || key === seen) return;
                  const first = seen === undefined;
                  seen = key;
                  // The first read is the baseline the plugin reads against.
                  if (!first) await handler(causes.take({ revision: ++revision, source }));
                })
                .catch((error) => log.warn("Reminder invalidation failed", error));
            };
            check("host");
            const offDomain = reminders.events.observeInvalidation((event) => check(event.source, event));
            const offReader =
              policy.grant.mode === "current"
                ? readingRuntime.observe((snapshot) => check("host", snapshot))
                : () => {};
            return {
              dispose: () => {
                stopped = true;
                offDomain();
                offReader();
              },
            };
          };
        },
      ),
    },
  });
}
