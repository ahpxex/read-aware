import { afterAll, expect, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";

if (process.env.ROAMING_SECRET_DURABILITY === "1") {
  const disk = new Map<string, string>();
  const events: { payload: { key: string; value: { sealed: string } | null } }[] = [];
  const pending: { key: string; resolve(): void; reject(error: unknown): void }[] = [];
  const obligations = new Set<string>();
  let hold = false;
  let rows: { key: string; valueJson: string }[] = [];
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  // What the sync cadence listens to; it starts again after every connection attempt.
  const target = { addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(globalThis, "document", { configurable: true, value: target });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { crypto, setTimeout, clearTimeout, ...target },
  });
  type Args = { key: string; value: string; roam?: boolean; onlyUnpublished?: boolean; events: typeof events };
  /** A credential write that lands on `disk` when it commits; held while `hold` is set. */
  const credentialWrite = (command: "secret_set" | "secret_delete") => (args: Args) =>
    new Promise<void>((resolve, reject) => {
      const commit = () => {
        if (args.roam === false && obligations.has(args.key)) {
          reject({ code: "ui/superseded", message: "superseded by a roaming write" });
          return;
        }
        if (command === "secret_delete") disk.delete(args.key);
        else disk.set(args.key, args.value);
        if (args.roam !== false && args.key.startsWith("ai-api-key")) obligations.add(args.key);
        resolve();
      };
      if (hold) pending.push({ key: args.key, resolve: commit, reject });
      else commit();
    });
  const native = installNativeShell()
    .answer("secret_keys", [])
    .answer("restored_credentials_pending", () => [...obligations])
    .answer("restored_credentials_enqueue_current", (args: Args) => {
      for (const slot of disk.keys())
        if (
          slot.startsWith("ai-api-key") &&
          (!args.onlyUnpublished || !rows.some((row) => row.key === `secret:${slot}`))
        )
          obligations.add(slot);
      return null;
    })
    .answer("restored_credentials_publish", (args: Args) => {
      const master = disk.get("sync.master-key");
      if (!master) return { events: [], sources: {}, awaitingConnection: true };
      const published = args.events
        .filter((event) => obligations.has(event.payload.key.slice(7)))
        .map((event) => {
          const slot = event.payload.key.slice(7),
            value = disk.get(slot);
          obligations.delete(slot);
          // The committed row as Rust's `EventRow` writes it: unset columns are null.
          const row = event as typeof event & Record<string, unknown>;
          return {
            ...event,
            schemaVersion: row.schemaVersion ?? null,
            aggregateType: row.aggregateType ?? null,
            aggregateId: row.aggregateId ?? null,
            actorId: row.actorId ?? null,
            origin: row.origin ?? null,
            createdAt: row.createdAt ?? null,
            payload: {
              key: event.payload.key,
              value: value ? { sealed: sealSecret(fromBase64(master), slot, value) } : null,
            },
          };
        });
      events.push(...published);
      return { events: published, sources: {}, awaitingConnection: false };
    })
    .answer("local_device_get", { deviceId: "secret-proof", lastHlcWallMs: null, lastHlcCounter: null })
    .answer("preferences_load_all", () => rows)
    .answer("commit_events", (args: Args) => {
      events.push(...args.events);
      return { appended: args.events.length, applied: args.events.length };
    })
    // A roaming setting and its preference event are written together; a
    // plugin's value before its publication is accepted is written alone.
    .answer("set_kv_batch", null)
    .answer("set_kv", null)
    .answer("secret_set", credentialWrite("secret_set"))
    .answer("secret_delete", credentialWrite("secret_delete"));
  afterAll(() => native.restore());
  const secrets = await import("./secret-store");
  const roaming = await import("./roaming-preferences");
  const { causalActor, actorCause, eventCause } = await import("./domain-actor");
  const { saveAIConfig } = await import("../features/ai/lib/ai-config");
  const { onAppEvent } = await import("./app-events");
  const { toBase64, fromBase64, sealSecret, openSecret } = await import("./sync-envelope");
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const key = new Uint8Array(32).fill(7);
  const slot = "ai-api-key.openai";
  const secretEvents = () => events.filter((event) => event.payload.key === `secret:${slot}`);
  const decoded = () =>
    secretEvents().map((event) =>
      event.payload.value === null ? null : openSecret(key, slot, event.payload.value.sealed),
    );

  test("only durable local credential values roam; rollback, remote overlays and catch-up honor that boundary", async () => {
    await secrets.hydrateSecrets();
    await secrets.setSecretAsync("sync.master-key", toBase64(key));
    hold = true;
    saveAIConfig({ provider: "openai", apiKey: "synthetic-rejected", model: "test" });
    await tick();
    expect(secretEvents()).toHaveLength(0);
    pending.shift()!.reject({ code: "fs/permission", message: "synthetic failure" });
    await secrets.afterSecretWrites(() => {});
    await tick();
    expect(decoded()).toEqual([]);
    expect(disk.has(slot)).toBe(false);

    secrets.setSecret(slot, "synthetic-first");
    secrets.setSecret(slot, "synthetic-later");
    await tick();
    expect(secrets.getSecret(slot)).toBe("synthetic-later");
    pending.shift()!.resolve();
    await tick();
    expect(decoded()).toEqual([]); // Drain waits for the accepted write queue, then publishes its latest durable value.
    expect(secrets.getDurableSecret(slot)).toBe("synthetic-first");
    pending.shift()!.reject({ code: "fs/permission", message: "synthetic failure" });
    await secrets.afterSecretWrites(() => {});
    await tick();
    expect(secrets.getSecret(slot)).toBe("synthetic-first");
    expect(decoded()).toEqual(["synthetic-first"]);

    secrets.deleteSecret(slot);
    await tick();
    pending.shift()!.reject({ code: "fs/permission", message: "synthetic failure" });
    await secrets.afterSecretWrites(() => {});
    expect(decoded()).toEqual(["synthetic-first"]);
    secrets.deleteSecret(slot);
    await tick();
    pending.shift()!.resolve();
    await tick();
    expect(decoded()).toEqual(["synthetic-first", null]);

    const changed: string[][] = [],
      sources: object[] = [],
      commits: object[] = [];
    const origin = causalActor("system");
    const stopCommit = secrets.onSecretCommit((_key, _source, commit) => commits.push(commit));
    const stop = onAppEvent("roaming-preferences-changed", (event) => {
      changed.push(event.keys);
      sources.push(event);
    });
    rows = [
      { key: `secret:${slot}`, valueJson: JSON.stringify({ sealed: sealSecret(key, slot, "synthetic-remote") }) },
    ];
    let finished = false;
    const refresh = roaming.refreshRoamingPreferences().then(() => {
      finished = true;
    });
    await tick();
    expect(finished).toBe(false);
    expect(changed).toEqual([]);
    pending.shift()!.reject({ code: "fs/permission", message: "synthetic failure" });
    await refresh;
    expect(changed).toEqual([]);
    expect(secrets.getSecret(slot)).toBe("");
    const recovery = roaming.refreshRoamingPreferences(origin);
    await tick();
    pending.shift()!.resolve();
    await recovery;
    expect(changed).toEqual([[`secret:${slot}`]]);
    expect(eventCause(sources.at(-1)!)).toBe(actorCause(origin));
    expect(eventCause(commits.at(-1)!)).toBe(actorCause(origin));
    stopCommit();
    expect(decoded()).toEqual(["synthetic-first", null]);
    expect(disk.get(slot)).toBe("synthetic-remote");
    stop();

    secrets.setSecret(slot, "synthetic-pending");
    const catchup = roaming.republishRoamingSecrets();
    await tick();
    expect(decoded()).toEqual(["synthetic-first", null]);
    pending.shift()!.reject({ code: "fs/permission", message: "synthetic failure" });
    await catchup;
    await tick();
    expect(decoded()).toEqual(["synthetic-first", null, "synthetic-remote"]);

    secrets.setSecret(slot, "synthetic-old-master");
    secrets.setSecret("sync.master-key", toBase64(new Uint8Array(32).fill(8)));
    await tick();
    pending.shift()!.resolve();
    await tick();
    expect(decoded().at(-1)).toBe("synthetic-remote");
    pending.shift()!.reject({ code: "fs/permission", message: "synthetic failure" });
    await secrets.afterSecretWrites(() => {});
    await tick();
    expect(decoded().at(-1)).toBe("synthetic-old-master");
    expect(JSON.stringify(events)).not.toContain("synthetic-");
    expect(events.some((event) => event.payload.key.startsWith("secret:sync."))).toBe(false);
    expect(pending).toHaveLength(0);
  });

  test("each remote row waits for newly queued local writes before comparing values", async () => {
    const second = "ai-api-key.anthropic";
    hold = false;
    await secrets.setSecretAsync(second, "synthetic-before", "remote");
    rows = [
      {
        key: `secret:${slot}`,
        valueJson: JSON.stringify({ sealed: sealSecret(key, slot, "synthetic-overlay-first") }),
      },
      {
        key: `secret:${second}`,
        valueJson: JSON.stringify({ sealed: sealSecret(key, second, "synthetic-overlay-second") }),
      },
    ];
    hold = true;
    const refresh = roaming.refreshRoamingPreferences();
    await tick();
    expect(pending[0].key).toBe(slot);
    secrets.setSecret(second, "synthetic-overlay-second");
    pending.shift()!.resolve();
    await tick();
    expect(pending[0].key).toBe(second);
    pending.shift()!.reject({ code: "fs/permission", message: "synthetic failure" });
    await tick();
    expect(pending[0]?.key).toBe(second);
    pending.shift()!.resolve();
    await refresh;
    expect(disk.get(second)).toBe("synthetic-overlay-second");
    expect(events.filter((event) => event.payload.key === `secret:${second}`)).toHaveLength(0);
  });

  test("failed connection credentials prevent account adoption and sync activation", async () => {
    const { persistConnection, persistTransportConnection } = await import("./sync/sync-scheduler");
    native.answer("sync_profile_get", {
      syncEnabled: false,
      remoteAccountId: null,
      encryptionKeyRef: null,
      lastPushAt: null,
      lastPullAt: null,
    });
    for (const connect of [
      () =>
        persistConnection({
          session: "synthetic-session",
          accountId: "synthetic-account",
          masterKeyBase64: toBase64(key),
        }),
      () =>
        persistTransportConnection({
          ref: "synthetic-ref",
          endpointId: "synthetic-endpoint",
          masterKeyBase64: toBase64(key),
        }),
    ]) {
      const start = native.calls.length;
      hold = true;
      const result = connect().catch((error) => error);
      await tick();
      pending.shift()!.reject({ code: "fs/permission", message: "synthetic failure" });
      expect((await result).code).toBe("fs/permission");
      const writes = native.calls.slice(start).filter((call) => call.command !== "sync_profile_get");
      expect(writes.map((call) => call.command)).toEqual(["secret_set"]);
      expect(pending).toHaveLength(0);
    }
  });
  test("durable preference publication keeps the originating operation in its broadcast", async () => {
    const { localKV } = await import("./local-store");
    const { onDomainEventBroadcast } = await import("./domain-events");
    const origin = causalActor("plugin:roaming-proof"),
      observed: object[] = [];
    const stop = onDomainEventBroadcast((event) => {
      if (
        event.type === "preference.changed" &&
        ["read-aware-app-settings", "read-aware-plugin.accepted-source.value"].includes(event.payload.key)
      )
        observed.push(event);
    });
    try {
      await localKV.setItemAsync("read-aware-app-settings", JSON.stringify({ theme: "dark" }), origin);
      await tick();
      expect(observed).toHaveLength(1);
      expect(eventCause(observed[0]!)).toBe(actorCause(origin));
      const { PluginPreferencePublication } = await import("./plugin-preference-publication");
      const scope = PluginPreferencePublication.begin("accepted-source", {}),
        acceptedOrigin = causalActor("plugin:accepted-source");
      try {
        await localKV.setItemAsync("read-aware-plugin.accepted-source.value", "3", acceptedOrigin);
        await roaming.acceptPluginPreferencePublication(scope);
        expect(observed).toHaveLength(2);
        expect(eventCause(observed[1]!)).toBe(actorCause(acceptedOrigin));
      } finally {
        scope.rollback();
      }
    } finally {
      stop();
    }
  });
} else {
  test("isolated credential publication durability", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, ROAMING_SECRET_DURABILITY: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("4 pass");
  });
}
