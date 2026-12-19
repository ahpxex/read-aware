import { expect, test } from "bun:test";

if (process.env.ROAMING_PREFERENCE_BACKFILL_PROOF === "1") {
  type Event = { type: string; aggregateId: string; payload: { key: string; value: unknown } };
  const committed: Event[] = [];
  // The projection: a committed preference.changed applies its row, as the
  // native committer does in the same transaction.
  const rows = new Map<string, string>([["read-aware-app-settings", '{"theme":"dark"}']]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args: { events?: Event[] }) => {
          if (command === "load_kv_all")
            return {
              "read-aware-migrated-v1": "1",
              "read-aware-migrated-memories-v1": "1",
              // Saved before roaming existed: a value with no event and no row.
              "read-aware-ai-preferences": '{"memoryEnabled":false}',
              // Already in the log.
              "read-aware-app-settings": '{"theme":"dark"}',
            };
          if (command === "local_device_get")
            return { deviceId: "backfill-proof", lastHlcWallMs: null, lastHlcCounter: null };
          if (command === "preferences_load_all") return [...rows].map(([key, valueJson]) => ({ key, valueJson }));
          if (command === "commit_events") {
            const events = args.events ?? [];
            committed.push(...events);
            for (const event of events)
              if (event.type === "preference.changed") rows.set(event.payload.key, JSON.stringify(event.payload.value));
            return { appended: events.length, applied: events.length };
          }
          if (command === "profile_initialize") return { migrated: false, snapshot: {} };
          if (command === "reading_time_genesis") return 0;
          // Boot's other loads (credentials, genesis reconciliation) find nothing.
          return [];
        },
      },
    },
  });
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
  }, 30_000);
}
