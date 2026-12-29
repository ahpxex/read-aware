import { afterAll, expect, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";

if (process.env.ROAMING_PREFERENCE_BACKFILL_PROOF === "1") {
  type Event = { type: string; aggregateId: string; payload: { key: string; value: unknown } };
  const committed: Event[] = [];
  // The projection: a committed preference.changed applies its row, as the
  // native committer does in the same transaction.
  const rows = new Map<string, string>([["read-aware-app-settings", '{"theme":"dark"}']]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  const native = installNativeShell()
    .answer("load_kv_all", {
      "read-aware-migrated-v1": "1",
      "read-aware-migrated-memories-v1": "1",
      // Saved before roaming existed: a value with no event and no row.
      "read-aware-ai-preferences": '{"memoryEnabled":false}',
      // Already in the log.
      "read-aware-app-settings": '{"theme":"dark"}',
    })
    .answer("local_device_get", { deviceId: "backfill-proof", lastHlcWallMs: null, lastHlcCounter: null })
    .answer("preferences_load_all", () => [...rows].map(([key, valueJson]) => ({ key, valueJson })))
    .answer("commit_events", (args: { events?: Event[] }) => {
      const events = args.events ?? [];
      committed.push(...events);
      for (const event of events)
        if (event.type === "preference.changed") rows.set(event.payload.key, JSON.stringify(event.payload.value));
      return { appended: events.length, applied: events.length };
    })
    .answer("profile_initialize", {
      migrated: false,
      snapshot: { summary: null, revision: `profile2:${"0".repeat(64)}` },
    })
    .answer("reading_time_genesis", 0)
    // Boot's other steps find nothing to do: the vocabulary handoff, sessions a
    // crash left open, the reading time, credentials and genesis reconciliation.
    .answer("vocabulary_migrate_to_plugin_documents", 0)
    .answer("reading_sessions_pending", [])
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] })
    .answer("secret_keys", [])
    .answer("list_event_aggregate_ids", [])
    .answer("library_load", [])
    .answer("library_list_collections", [])
    .answer("annotations_list", [])
    .answer("ai_chat_load_all", [])
    .answer("memories_list_all", [])
    .answer("restored_credentials_enqueue_current", null)
    .answer("restored_credentials_pending", []);
  afterAll(() => native.restore());
  const { hydrateLocalStore } = await import("./local-store");
  const { hydrateRoamingPreferences } = await import("./roaming-preferences");
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
  const published = () =>
    committed.filter((event) => event.type === "preference.changed").map((event) => event.payload);

  test("a setting saved before roaming existed is published once at startup, never again", async () => {
    await hydrateLocalStore();
    await hydrateRoamingPreferences();
    await settle();
    expect(published()).toEqual([{ key: "read-aware-ai-preferences", value: { memoryEnabled: false } }]);

    // The next startup finds the row the backfill applied: nothing travels twice.
    await hydrateRoamingPreferences();
    await settle();
    expect(published()).toHaveLength(1);
  });
} else {
  test("isolated roaming preference backfill", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, ROAMING_PREFERENCE_BACKFILL_PROOF: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("1 pass");
  });
}
