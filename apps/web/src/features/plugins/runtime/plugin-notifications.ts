/**
 * Notifications 1.0 (`service:notifications`): a plugin posts one system
 * notification now, on this device. The host never asks for the OS
 * permission on a plugin's behalf; the reader grants it in Settings →
 * Reminders. A book named by the notification must be inside the plugin's
 * book grant, since a tap opens it. The host names the plugin in the title
 * (`plugins:notificationTitle`), so no plugin can pass as the app or another
 * plugin.
 */
import { AppError } from "@read-aware/core";
import type { PluginNotification } from "@read-aware/plugin-types";
import type { PluginBookAccessPolicy } from "../../../domain/plugin-object-access";
import { reminderDelivery, type PluginNotificationStatus } from "../../../platform/reminder-delivery";
import { i18n } from "../../../i18n";
import type { PluginLifecycleController } from "./plugin-lifecycle";

export const PLUGIN_NOTIFICATION_TITLE_MAX = 120;
export const PLUGIN_NOTIFICATION_BODY_MAX = 1000;
/** Manifest names are unbounded; the attributed title keeps at most this much of one. */
const PLUGIN_NAME_SHOWN_MAX = 60;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Per plugin, across activations: a plugin cannot reset its rate by reloading. */
export const PLUGIN_NOTIFICATION_RATE = [
  { windowMs: 60_000, max: 6 },
  { windowMs: 3_600_000, max: 60 },
] as const;

const HOUR_MS = PLUGIN_NOTIFICATION_RATE[1].windowMs;
/** When each plugin's recent notifications were sent, oldest first. */
const sentAt = new Map<string, number[]>();

function invalid(detail: string): AppError {
  return new AppError("plugin/notification-invalid", `Invalid notification: ${detail}`);
}

export function normalizePluginNotification(input: unknown): PluginNotification {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid("expected an object");
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some((key) => key !== "title" && key !== "body" && key !== "bookId"))
    throw invalid("unknown field");
  const title = typeof value.title === "string" ? value.title.trim() : "";
  if (!title || title.length > PLUGIN_NOTIFICATION_TITLE_MAX) throw invalid("title");
  if (value.body !== undefined && typeof value.body !== "string") throw invalid("body");
  const body = (value.body as string | undefined)?.trim();
  if (body && body.length > PLUGIN_NOTIFICATION_BODY_MAX) throw invalid("body");
  if (value.bookId !== undefined && (typeof value.bookId !== "string" || !value.bookId.trim())) throw invalid("bookId");
  return { title, ...(body ? { body } : {}), ...(value.bookId ? { bookId: value.bookId as string } : {}) };
}

/** Reserves a slot for one more notification from `pluginId`, or throws when
 * it would pass a rate window. The caller releases it if nothing was posted;
 * reserving first keeps concurrent sends from overrunning the windows. */
function reserve(pluginId: string, now: number): () => void {
  const recent = (sentAt.get(pluginId) ?? []).filter((at) => now - at < HOUR_MS);
  for (const { windowMs, max } of PLUGIN_NOTIFICATION_RATE) {
    if (recent.filter((at) => now - at < windowMs).length >= max)
      throw new AppError("plugin/notification-rate-limited", `At most ${max} notifications per ${windowMs / 1000}s`);
  }
  sentAt.set(pluginId, [...recent, now]);
  return () => {
    const entries = sentAt.get(pluginId);
    const index = entries?.lastIndexOf(now) ?? -1;
    if (index >= 0) entries!.splice(index, 1);
  };
}

/** "<plugin>: <title>" in the app's language; the plugin's name comes from its installed manifest. */
export function attributedNotificationTitle(pluginName: string, title: string): string {
  // Cut between user-perceived characters, never inside an emoji or a combining sequence.
  const name = Array.from(graphemes.segment(pluginName.trim()), (part) => part.segment);
  const plugin =
    name.length > PLUGIN_NAME_SHOWN_MAX ? `${name.slice(0, PLUGIN_NAME_SHOWN_MAX - 1).join("")}…` : name.join("");
  return i18n.t("notificationTitle", { ns: "plugins", plugin, title });
}

export function createPluginNotifications(
  pluginId: string,
  /** The plugin's name in the current app language, read when each notification is posted. */
  pluginName: () => string,
  lifecycle: Pick<PluginLifecycleController, "assertActive">,
  access: Pick<PluginBookAccessPolicy, "assertBook">,
  post: (notification: PluginNotification & { pluginId: string }) => Promise<PluginNotificationStatus> = (n) =>
    reminderDelivery.send(n),
  now: () => number = Date.now,
): NonNullable<import("@read-aware/plugin-types").PluginHostServices["notifications"]> {
  return {
    async send(input) {
      lifecycle.assertActive("services.notifications.send");
      const notification = normalizePluginNotification(input);
      if (notification.bookId) access.assertBook(notification.bookId, "services.notifications.send");
      const release = reserve(pluginId, now());
      let status: PluginNotificationStatus;
      try {
        status = await post({
          pluginId,
          ...notification,
          title: attributedNotificationTitle(pluginName(), notification.title),
        });
      } catch (error) {
        release();
        throw error;
      }
      if (status !== "sent") release();
      return { status };
    },
  };
}

/** Tests only: forget every plugin's recent notifications. */
export function resetPluginNotificationRate(): void {
  sentAt.clear();
}
