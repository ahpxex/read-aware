import { afterAll, expect, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";
import {
  afterSecretWrites,
  deleteSecret,
  getSecret,
  hydrateSecrets,
  onSecretCommit,
  setSecret,
  type SecretCommit,
} from "./secret-store";
import { afterSettingsWrites } from "../domain/settings/observation-sources";
import { causalActor, actorCause, eventCause, reactionActor } from "./domain-actor";
import { localKV } from "./local-store";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
if (process.env.SECRET_ORDERING_CASE === "1") {
  const pending: { command: string; resolve(): void; reject(error: unknown): void }[] = [];
  // No key an older build left in the webview's storage: boot's hydrate reads it first.
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  const native = installNativeShell().answer("secret_keys", []);
  afterAll(() => native.restore());
  for (const command of ["secret_set", "secret_delete", "set_kv"])
    native.answer(command, () => new Promise<void>((resolve, reject) => pending.push({ command, resolve, reject })));
  test("credential writes preserve newer optimism, roll back failures, and expose only committed slot notifications", async () => {
    await hydrateSecrets();
    const seen: unknown[] = [];
    const origin = reactionActor("plugin:sample", "rule:plugin:sample:credential", actorCause(causalActor("system"))!)!;
    const commits: SecretCommit[] = [];
    const stop = onSecretCommit((key, source, commit) => {
      seen.push({ key, source });
      commits.push(commit);
    });
    setSecret("ai-api-key.test", "synthetic-first");
    setSecret("ai-api-key.test", "synthetic-next", "remote", origin);
    expect(getSecret("ai-api-key.test")).toBe("synthetic-next");
    await tick();
    expect(pending).toHaveLength(1);
    pending.shift()!.reject({ code: "db/locked", message: "database is locked" });
    await tick();
    expect(getSecret("ai-api-key.test")).toBe("synthetic-next");
    expect(seen).toEqual([]);
    pending.shift()!.resolve();
    await afterSecretWrites(() => {});
    expect(seen).toEqual([{ key: "ai-api-key.test", source: "remote" }]);
    expect(commits.map(eventCause)).toEqual([actorCause(origin)]);
    expect(JSON.stringify(commits)).not.toContain("synthetic");
    expect(() => reactionActor("plugin:sample", "rule:plugin:sample:credential", eventCause(commits[0]!)!)).toThrow(
      "Event reaction would repeat a causal step",
    );
    deleteSecret("ai-api-key.test");
    await tick();
    pending.shift()!.reject({ code: "db/locked", message: "database is locked" });
    await afterSecretWrites(() => {});
    expect(getSecret("ai-api-key.test")).toBe("synthetic-next");
    expect(JSON.stringify(seen)).not.toContain("synthetic");
    stop();
  });
  test("settings barrier rechecks KV writes accepted while a credential write was pending", async () => {
    setSecret("ai-api-key.test", "synthetic-latest");
    let sampled = false;
    const read = afterSettingsWrites(() => {
      sampled = true;
      return localKV.getItem("test-setting");
    });
    await tick();
    expect(sampled).toBe(false);
    const kv = localKV.setItemAsync("test-setting", "later");
    await tick();
    const secret = pending.findIndex((item) => item.command === "secret_set");
    pending.splice(secret, 1)[0].resolve();
    await tick();
    expect(sampled).toBe(false);
    pending.shift()!.resolve();
    await kv;
    expect(await read).toBe("later");
  });
} else {
  test("isolated native credential ordering and settings barrier", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, SECRET_ORDERING_CASE: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("2 pass");
  }, 30_000);
}
