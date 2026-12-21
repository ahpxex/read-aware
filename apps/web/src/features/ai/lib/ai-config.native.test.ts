/**
 * The AI configuration's credentials as the desktop app keeps them: the real
 * config reader, the encrypted-credential seam (`secret-store`, its write
 * queue and rollback) and the KV store, with only the native side answered
 * (`secret_set`, `secret_delete`, the KV and event writes).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { localKV } from "@/platform/local-store";
import { afterSecretWrites, getSecret, hydrateSecrets, setSecretAsync } from "@/platform/secret-store";
import { AI_CONFIG_KEY, apiKeyReadFailure, getAIConfig } from "./ai-config";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // The device's store as this test needs it: no credentials beyond the ones
  // it saves. The AI configuration is a device-local KV entry (it does not
  // roam), so it is written with `set_kv` / `delete_kv`.
  app.native
    .answer("secret_keys", [])
    .answer("secret_set", null)
    .answer("secret_delete", null)
    .answer("set_kv", null)
    .answer("delete_kv", null);
  await hydrateSecrets();
});
afterEach(async () => {
  // Module state outlives the test: take its credentials and config away again.
  app.native.answer("secret_set", null).answer("secret_delete", null);
  await setSecretAsync("ai-api-key", "");
  await setSecretAsync("ai-api-key.openai", "");
  await localKV.removeItemAsync(AI_CONFIG_KEY);
  await app.cleanup();
});

const deleted = () => app.native.callsTo("secret_delete").map((args) => (args as { key: string }).key);

test("a key from the single-slot era is not deleted until its copy in the provider's slot is saved", async () => {
  await localKV.setItemAsync(
    AI_CONFIG_KEY,
    JSON.stringify({ provider: "openai", models: { openai: { model: "gpt" } } }),
  );
  await setSecretAsync("ai-api-key", "sk-legacy-fixture");
  app.native.fail("secret_set", "db/locked", "database is locked");

  // Reading the configuration adopts the old key into the provider's slot.
  expect(getAIConfig()?.apiKey).toBe("sk-legacy-fixture");
  await afterSecretWrites(() => {});

  // The copy failed, so the only copy stays.
  expect(deleted()).not.toContain("ai-api-key");
  expect(getSecret("ai-api-key")).toBe("sk-legacy-fixture");
  expect(getSecret("ai-api-key.openai")).toBe("");

  // The next read adopts it again, and this time the old slot goes.
  app.native.answer("secret_set", null);
  expect(getAIConfig()?.apiKey).toBe("sk-legacy-fixture");
  await afterSecretWrites(() => {});
  await afterSecretWrites(() => {});
  expect(getSecret("ai-api-key.openai")).toBe("sk-legacy-fixture");
  expect(deleted()).toContain("ai-api-key");
  expect(getSecret("ai-api-key")).toBe("");
  // The failure was logged (the file log is written asynchronously), the key never.
  for (let tries = 0; tries < 100 && !app.native.logs.some((line) => line.message.includes("secret_set")); tries++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(app.native.logs.some((line) => line.message.includes("secret_set"))).toBe(true);
  expect(app.native.logs.some((line) => line.message.includes("sk-legacy-fixture"))).toBe(false);
});

test("a provider's key the store read is not reported unreadable because the single-slot era's slot was", async () => {
  // At launch the provider's own slot reads, the retired single slot does not.
  app.native
    .answer("secret_keys", ({ prefix }: { prefix: string }) =>
      prefix === "ai-api-key" ? ["ai-api-key", "ai-api-key.openai"] : [],
    )
    .answer("secret_get", ({ key }: { key: string }) => {
      if (key === "ai-api-key") throw { code: "db/locked", message: "database is locked" };
      return key === "ai-api-key.openai" ? "sk-openai-fixture" : null;
    });
  await hydrateSecrets();

  expect(getSecret("ai-api-key.openai")).toBe("sk-openai-fixture");
  expect(apiKeyReadFailure("openai")).toBeNull();
  // A provider with no key of its own still learns why the old slot read empty.
  expect(apiKeyReadFailure("anthropic")).toMatchObject({ code: "db/locked" });
});
