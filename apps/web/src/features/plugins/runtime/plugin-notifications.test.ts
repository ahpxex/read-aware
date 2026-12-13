import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { PluginNotification } from "@read-aware/plugin-types";
import { pluginObjectAccessDenied } from "../../../domain/plugin-object-access";
import { i18n, initI18n } from "../../../i18n";
import {
  attributedNotificationTitle,
  createPluginNotifications,
  normalizePluginNotification,
  resetPluginNotificationRate,
} from "./plugin-notifications";

const active = { assertActive: () => {} };
const anyBook = { assertBook: () => {} };
const onlyBook = (granted: string) => ({
  assertBook: (bookId: string, operation: string) => {
    if (bookId !== granted) throw pluginObjectAccessDenied(operation, bookId);
  },
});

beforeAll(() => initI18n("en"));
afterEach(resetPluginNotificationRate);

describe("plugin notifications", () => {
  test("posts a trimmed notification under the plugin's id", async () => {
    const posted: (PluginNotification & { pluginId: string })[] = [];
    const service = createPluginNotifications(
      "demo",
      () => "Demo",
      active,
      anyBook,
      async (n) => {
        posted.push(n);
        return "sent";
      },
    );
    expect(await service.send({ title: "  Time to read  ", body: " Chapter 3 ", bookId: "b1" })).toEqual({
      status: "sent",
    });
    // The host, not the plugin, names the plugin in the title.
    expect(posted).toEqual([{ pluginId: "demo", title: "Demo: Time to read", body: "Chapter 3", bookId: "b1" }]);
  });

  test("the attribution follows the app language and keeps a long name short", async () => {
    expect(attributedNotificationTitle("x".repeat(80), "Hi")).toBe(`${"x".repeat(59)}…: Hi`);
    // Emoji with joiners count as one character and are never split.
    expect(attributedNotificationTitle("👩‍👩‍👧".repeat(70), "Hi")).toBe(`${"👩‍👩‍👧".repeat(59)}…: Hi`);
    await i18n.changeLanguage("zh-Hans");
    try {
      expect(attributedNotificationTitle("词典", "今日单词")).toBe("词典：今日单词");
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  test("rejects malformed notifications before posting", () => {
    expect(() => normalizePluginNotification({ title: "  " })).toThrow("Invalid notification");
    expect(() => normalizePluginNotification({ title: "x".repeat(121) })).toThrow("Invalid notification");
    expect(() => normalizePluginNotification({ title: "ok", body: "x".repeat(1001) })).toThrow("Invalid notification");
    expect(() => normalizePluginNotification({ title: "ok", url: "https://example.com" })).toThrow(
      "Invalid notification",
    );
    expect(normalizePluginNotification({ title: "ok", body: "   " })).toEqual({ title: "ok" });
  });

  test("a book outside the grant is refused", async () => {
    let posts = 0;
    const service = createPluginNotifications(
      "demo",
      () => "Demo",
      active,
      onlyBook("granted"),
      async () => {
        posts++;
        return "sent";
      },
    );
    await expect(service.send({ title: "Hi", bookId: "other" })).rejects.toMatchObject({
      code: "plugin/object-access-denied",
    });
    expect(await service.send({ title: "Hi", bookId: "granted" })).toEqual({ status: "sent" });
    expect(await service.send({ title: "Hi" })).toEqual({ status: "sent" });
    expect(posts).toBe(2);
  });

  test("limits each plugin to 6 a minute and 60 an hour, counting only what was shown", async () => {
    let clock = 0;
    let status: "sent" | "not-permitted" = "not-permitted";
    const service = createPluginNotifications(
      "demo",
      () => "Demo",
      active,
      anyBook,
      async () => status,
      () => clock,
    );
    // Refused by the OS: nothing shown, nothing counted.
    for (let i = 0; i < 10; i++) expect(await service.send({ title: "x" })).toEqual({ status: "not-permitted" });
    status = "sent";
    for (let i = 0; i < 6; i++) await service.send({ title: "x" });
    await expect(service.send({ title: "x" })).rejects.toMatchObject({ code: "plugin/notification-rate-limited" });
    // Another plugin has its own allowance.
    const other = createPluginNotifications(
      "other",
      () => "Other",
      active,
      anyBook,
      async () => "sent",
      () => clock,
    );
    expect(await other.send({ title: "x" })).toEqual({ status: "sent" });
    for (let minute = 1; minute < 10; minute++) {
      clock = minute * 60_000;
      for (let i = 0; i < 6; i++) await service.send({ title: "x" });
    }
    clock = 10 * 60_000;
    await expect(service.send({ title: "x" })).rejects.toMatchObject({ code: "plugin/notification-rate-limited" });
    clock = 60 * 60_000;
    expect(await service.send({ title: "x" })).toEqual({ status: "sent" });
  });

  test("concurrent sends cannot overrun the minute", async () => {
    const service = createPluginNotifications(
      "demo",
      () => "Demo",
      active,
      anyBook,
      async () => "sent",
      () => 0,
    );
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => service.send({ title: "x" })));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(6);
  });

  test("a failed post gives its slot back", async () => {
    let fail = true;
    const service = createPluginNotifications(
      "demo",
      () => "Demo",
      active,
      anyBook,
      async () => {
        if (fail) throw new Error("os");
        return "sent";
      },
      () => 0,
    );
    for (let i = 0; i < 6; i++) await expect(service.send({ title: "x" })).rejects.toThrow("os");
    fail = false;
    expect(await service.send({ title: "x" })).toEqual({ status: "sent" });
  });
});
