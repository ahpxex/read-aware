/**
 * An AI connection as Settings leaves one: a service, its key and a model, in
 * the device's settings and credential store, which every reader of them
 * follows. For the flows that start with AI set up; without it a new
 * conversation says it needs one. Module state shared by every suite in the
 * process: a suite that connects disconnects when its test is over.
 */
import type { AppDom } from "./app-dom";
import { clearAIConfig, saveAIConfig } from "@/features/ai/lib/ai-config";
import { flushLocalKV } from "@/platform/local-store";
import { flushSecretWrites, hydrateSecrets } from "@/platform/secret-store";

export async function connectAI(app: AppDom): Promise<void> {
  app.native
    .answer("secret_keys", [])
    .answer("secret_set", null)
    .answer("secret_delete", null)
    .answer("set_kv", null)
    .answer("delete_kv", null);
  await hydrateSecrets();
  saveAIConfig({ provider: "openai", apiKey: "sk-test", model: "gpt-4o-mini" });
  await Promise.all([flushLocalKV(), flushSecretWrites()]);
}

export async function disconnectAI(): Promise<void> {
  clearAIConfig();
  await Promise.all([flushLocalKV(), flushSecretWrites()]);
}
