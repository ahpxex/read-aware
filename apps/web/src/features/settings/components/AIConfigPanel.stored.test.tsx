/**
 * Settings → AI as the desktop app runs it, against what the store keeps: the
 * panel, its debounced write-through and the roaming preference it saves
 * through the KV queue (`set_kv_batch`), with the shell's write-failure toasts
 * beside it and only the native side answered.
 * The Custom provider keeps the model a plain text field and needs no
 * catalog download.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { wait } from "@read-aware/ui/testing";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { LocalWriteFailureToasts } from "@/components/LocalWriteFailureToasts";
import { AI_CONFIG_KEY } from "@/features/ai/lib/ai-config";
import { deleteSecretAsync, hydrateSecrets } from "@/platform/secret-store";
import { useAISetup } from "../hooks/useAISetup";
import { AIAdvancedGroup, AIConnectionGroup } from "./AIConfigPanel";

function ModelPage() {
  const setup = useAISetup();
  return (
    <>
      <AIConnectionGroup setup={setup} />
      <AIAdvancedGroup setup={setup} />
    </>
  );
}

function storedConfig(model: string, customBaseUrl = "https://llm.example/v1"): string {
  return JSON.stringify({
    provider: "custom",
    models: {
      custom: { model, thinkingLevel: "medium", customBaseUrl, customApi: "openai-completions" },
    },
  });
}

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // No credentials are stored, and no ReadAware account is signed in: the
  // Custom provider's form does not depend on either.
  app.native.answer("secret_keys", []);
  app.native.answer("sync_profile_get", {
    syncEnabled: false,
    remoteAccountId: null,
    encryptionKeyRef: null,
    lastPushAt: null,
    lastPullAt: null,
  });
  await hydrateSecrets();
  // The credential snapshot is module state other suites write: start every
  // test without a Custom key (nor the single-slot era's), removed the way a
  // synced removal lands (no roaming event).
  app.native.answer("secret_delete", null);
  await deleteSecretAsync("ai-api-key.custom", "remote");
  await deleteSecretAsync("ai-api-key", "remote");
  await seedLocalKV({ [AI_CONFIG_KEY]: storedConfig("model-one") });
});
afterEach(() => app.cleanup());

async function renderPanel() {
  await app.render(
    <>
      <LocalWriteFailureToasts />
      <ModelPage />
    </>,
  );
  const model = (await app.screen.findByLabelText("Primary model", { selector: "input" })) as HTMLInputElement;
  expect(model.value).toBe("model-one");
  return model;
}

test("a model the store refuses to keep goes back and says why", async () => {
  const model = await renderPanel();
  app.native.fail("set_kv_batch", "db/locked", "database is locked");

  await app.user.clear(model);
  await app.user.type(model, "model-two");
  // The edit is written after the panel's short debounce.
  await wait(400);

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect((app.screen.getByLabelText("Primary model", { selector: "input" }) as HTMLInputElement).value).toBe(
    "model-one",
  );
});

test("AI settings changed elsewhere show in the open panel", async () => {
  await renderPanel();

  await act(() => seedLocalKV({ [AI_CONFIG_KEY]: storedConfig("model-nine") }));

  expect((app.screen.getByLabelText("Primary model", { selector: "input" }) as HTMLInputElement).value).toBe(
    "model-nine",
  );
});

test("a change from elsewhere does not undo the address being typed, and both are saved", async () => {
  await renderPanel();
  const address = app.screen.getByLabelText("Custom Base URL", { selector: "input" }) as HTMLInputElement;
  await app.user.clear(address);
  await app.user.type(address, "https://other.example/v1");

  await act(() => seedLocalKV({ [AI_CONFIG_KEY]: storedConfig("model-nine") }));

  expect((app.screen.getByLabelText("Primary model", { selector: "input" }) as HTMLInputElement).value).toBe(
    "model-nine",
  );
  expect(address.value).toBe("https://other.example/v1");
  await wait(400);
  const saved = app.native.callsTo("set_kv_batch").at(-1) as { entries: [string, string][] };
  const [key, value] = saved.entries[0]!;
  expect(key).toBe(AI_CONFIG_KEY);
  expect(JSON.parse(value).models.custom).toMatchObject({
    model: "model-nine",
    customBaseUrl: "https://other.example/v1",
  });
});

test("a key the credential store refuses to keep is taken back out of the field", async () => {
  await renderPanel();
  app.native.fail("secret_set", "db/locked", "database is locked");

  await app.user.type(app.screen.getByLabelText("API Key", { selector: "input" }), "sk-refused");
  await wait(400);

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect((app.screen.getByLabelText("API Key", { selector: "input" }) as HTMLInputElement).value).toBe("");
  // The rest of the form, saved beside it, stays as it is.
  expect((app.screen.getByLabelText("Primary model", { selector: "input" }) as HTMLInputElement).value).toBe(
    "model-one",
  );
});

test("a saved key the store could not read at launch says so, not an empty key field, and trying again shows it", async () => {
  const key = "sk-custom-Hm4Tq8Wz2Rk6Yb1Nc9Vx";
  // The key is saved, but the store is busy when the app reads it at launch.
  app.native
    .answer("secret_keys", ({ prefix }: { prefix: string }) => (prefix === "ai-api-key" ? ["ai-api-key.custom"] : []))
    .fail("secret_get", "db/locked", "database is locked");
  await hydrateSecrets();
  try {
    await renderPanel();

    const alert = await app.screen.findByRole("alert");
    expect(alert.textContent).toContain("Your saved key couldn’t be read.");
    expect(alert.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
    expect(alert.textContent).not.toContain("database is locked");

    // The store answers now: trying again reads the key into the field.
    app.native.answer("secret_get", ({ key: slot }: { key: string }) => (slot === "ai-api-key.custom" ? key : null));
    await app.user.click(app.screen.getByRole("button", { name: "Try again" }));

    await eventually(() =>
      expect((app.screen.getByLabelText("API Key", { selector: "input" }) as HTMLInputElement).value).toBe(key),
    );
    expect(app.screen.queryByRole("alert")).toBeNull();
  } finally {
    // Module state outlives the test: take the credential away again.
    await deleteSecretAsync("ai-api-key.custom", "remote");
  }
});
