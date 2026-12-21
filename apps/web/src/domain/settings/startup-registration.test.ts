/**
 * The OS startup registration in a settings write, as the desktop app runs it:
 * the settings domain, the device-local KV queue it commits through, and only
 * the native side answered. An unreadable registration refuses only a write
 * that changes it.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { DEFAULT_GENERAL_SETTINGS, GENERAL_SETTINGS_KEY } from "@/features/settings/lib/general-settings";
import { READER_PREFERENCES_KEY } from "@/features/settings/lib/reader-settings";
import { createSettingsDomain } from "./domain";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  await seedLocalKV({
    [GENERAL_SETTINGS_KEY]: JSON.stringify({ ...DEFAULT_GENERAL_SETTINGS, language: "en", launchAtStartup: true }),
    [READER_PREFERENCES_KEY]: null,
  });
  app.native.fail("desktop_startup_enabled", "settings/unavailable", "Reading startup registration: denied");
});
afterEach(() => app.cleanup());

const writtenKeys = () =>
  app.native
    .callsTo("set_kv_batch")
    .flatMap((call) => (call as { entries: [string, unknown][] }).entries.map(([key]) => key));

test("a reader setting saves while the OS cannot report the startup registration", async () => {
  const seeded = writtenKeys().length;

  await createSettingsDomain("user").commands.update([
    { path: "reading.textAlign", value: "start", target: { kind: "global" } },
  ]);

  expect(writtenKeys().slice(seeded)).toEqual([READER_PREFERENCES_KEY]);
});

test("a general setting keeps the stored startup preference when the OS cannot report it", async () => {
  const seeded = app.native.callsTo("set_kv_batch").length;

  await createSettingsDomain("user").commands.update([{ path: "general.language", value: "de" }]);

  const [call] = app.native.callsTo("set_kv_batch").slice(seeded) as { entries: [string, string][] }[];
  const general = call!.entries.find(([key]) => key === GENERAL_SETTINGS_KEY)!;
  expect(JSON.parse(general[1])).toMatchObject({ language: "de", launchAtStartup: true });
});

test("turning startup on or off still needs the OS state, and writes nothing without it", async () => {
  const seeded = app.native.callsTo("set_kv_batch").length;

  const refused = createSettingsDomain("user").commands.update([{ path: "general.launchAtStartup", value: false }]);

  expect(refused).rejects.toMatchObject({ code: "settings/unavailable" });
  await refused.catch(() => undefined);
  expect(app.native.callsTo("set_kv_batch").length).toBe(seeded);
});
