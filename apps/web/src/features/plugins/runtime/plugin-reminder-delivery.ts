/**
 * Reminder Delivery 1.0 (`reminders:manage`, built-in plugins only): this
 * device's side of reminders for the plugin that provides them — the OS
 * permissions to notify and to ring alarms, the occurrences missed while the
 * app was closed, and a request to re-read when any of them may have changed.
 * The native shell keeps delivering (apps/desktop/src-tauri/src/reminders.rs);
 * whether it does at all follows whether such a plugin runs
 * (reminders-provider.ts).
 */
import { AppError, type ProjectionInvalidation } from "@read-aware/core";
import type { PluginDisposable, PluginHostServices } from "@read-aware/plugin-types";
import { observeReminderInvalidation } from "@/domain/reminders";
import { eventCause, ObservationCauses, stampEventCause, type DomainActor } from "@/platform/domain-actor";
import { createLogger } from "@/platform/logger";
import { reminderDelivery } from "@/platform/reminder-delivery";
import type { PluginLifecycleController } from "./plugin-lifecycle";

const log = createLogger("plugin-reminder-delivery");

export type PluginReminderDeliveryService = NonNullable<PluginHostServices["reminderDelivery"]>;

/** The host's delivery seam, injectable for tests. */
export type ReminderDeliverySource = Pick<
  typeof reminderDelivery,
  | "permission"
  | "requestPermission"
  | "alarmPermission"
  | "requestAlarmPermission"
  | "missed"
  | "clearMissed"
  | "onMissedCleared"
  | "onReturned"
>;

type ObserveReminders = (
  handler: (event: ProjectionInvalidation) => unknown,
  lifetime?: AbortSignal,
  actor?: DomainActor,
) => () => void;

export function createPluginReminderDelivery(
  lifecycle: Pick<PluginLifecycleController, "assertActive" | "read" | "signal">,
  /** Ties an observation to the activation, which disposes it on stop. */
  track: (factory: () => PluginDisposable) => PluginDisposable,
  operationActor: DomainActor,
  delivery: ReminderDeliverySource = reminderDelivery,
  observeReminders: ObserveReminders = observeReminderInvalidation,
): PluginReminderDeliveryService {
  return {
    permission: () => lifecycle.read("services.reminderDelivery.permission", () => delivery.permission()),
    requestPermission: async () => {
      lifecycle.assertActive("services.reminderDelivery.requestPermission");
      return delivery.requestPermission();
    },
    alarmPermission: () =>
      lifecycle.read("services.reminderDelivery.alarmPermission", () => delivery.alarmPermission()),
    requestAlarmPermission: async () => {
      lifecycle.assertActive("services.reminderDelivery.requestAlarmPermission");
      return delivery.requestAlarmPermission();
    },
    missed: () =>
      lifecycle.read("services.reminderDelivery.missed", async () =>
        // A copy of each entry, so nothing the plugin keeps aliases host state.
        (await delivery.missed()).map(({ reminderId, title, bookId, at }) => ({
          reminderId,
          title,
          ...(bookId ? { bookId } : {}),
          at,
        })),
      ),
    clearMissed: async () => {
      lifecycle.assertActive("services.reminderDelivery.clearMissed");
      await delivery.clearMissed(operationActor);
    },
    observe: (handler) => {
      if (typeof handler !== "function")
        throw new AppError("ui/invalid-target", "Expected a reminder delivery callback");
      lifecycle.assertActive("services.reminderDelivery.observe");
      return track(() => {
        let stopped = false,
          draining = false,
          dirty = false,
          revision = 0;
        const causes = new ObservationCauses(operationActor);
        /** Changes coalesce: one call carries every cause since the last. */
        const drain = async () => {
          try {
            while (!stopped && dirty) {
              dirty = false;
              try {
                await handler(causes.take({ revision: ++revision }));
              } catch (error) {
                log.warn("Reminder delivery observer failed", error);
              }
            }
          } finally {
            draining = false;
          }
        };
        const changed = (source?: object) => {
          if (stopped) return;
          causes.add(source && eventCause(source) ? source : stampEventCause({}));
          dirty = true;
          if (draining) return;
          draining = true;
          queueMicrotask(() => void drain());
        };
        const stops = [
          // The first invalidation is the subscription's baseline, not a change.
          observeReminders(
            (event) => {
              if (event.source !== "initial") changed(event);
            },
            lifecycle.signal,
            operationActor,
          ),
          delivery.onMissedCleared(changed),
          delivery.onReturned(() => changed()),
        ];
        return {
          dispose: () => {
            if (stopped) return;
            stopped = true;
            for (const stop of stops) stop();
          },
        };
      });
    },
  };
}
