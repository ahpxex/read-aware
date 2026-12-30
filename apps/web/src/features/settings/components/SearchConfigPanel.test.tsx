/**
 * Settings → AI → Web search as the desktop app runs it: the page,
 * `useSearchConfig`, its debounced write-through and the device-local KV and
 * secret stores, with the shell's write-failure toasts beside it and only the
 * native side answered (`set_kv`, `set_kv_batch`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { wait } from "@read-aware/ui/testing";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { LocalWriteFailureToasts } from "@/components/LocalWriteFailureToasts";
import { AI_CONFIG_KEY } from "@/features/ai/lib/ai-config";
import { SEARCH_CONFIG_KEY } from "@/features/ai/lib/search-config";
import { deleteSecretAsync } from "@/platform/secret-store";
import { hostMaintenance } from "@/services/maintenance";
import { SettingsStandIn } from "@/story-support/settings-page";
import { AIPanel } from "../sections/AIPanel";

const SIGNED_OUT = {
  syncEnabled: false,
  remoteAccountId: null,
  encryptionKeyRef: null,
  lastPushAt: null,
  lastPullAt: null,
};

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  await seedLocalKV({ [SEARCH_CONFIG_KEY]: JSON.stringify({ enabled: true, provider: "tinyfish" }) });
  // The credential snapshot is module state too: start every test without a
  // TinyFish key, removed the way a synced removal lands (no roaming event).
  app.native.answer("secret_delete", null);
  // What the section reads beside web search: no account signed in.
  app.native.answer("sync_profile_get", SIGNED_OUT);
  await deleteSecretAsync("ai-api-key.search.tinyfish", "remote");
});
afterEach(() => app.cleanup());

async function renderPanel() {
  await app.render(
    <>
      <LocalWriteFailureToasts />
      <SettingsStandIn at="ai/webSearch">
        <AIPanel />
      </SettingsStandIn>
    </>,
  );
  return app.screen.findByRole("switch", { name: "Allow web search" });
}

test("a search switch the store refuses to keep goes back on and says why", async () => {
  const toggle = await renderPanel();
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  app.native.fail("set_kv", "db/locked", "database is locked");
  app.native.fail("set_kv_batch", "db/locked", "database is locked");

  await app.user.click(toggle);
  // The edit is written after the panel's short debounce.
  await wait(400);

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect(app.screen.getByRole("switch", { name: "Allow web search" }).getAttribute("aria-checked")).toBe("true");
});

test("search settings changed on another device show in the open panel", async () => {
  await renderPanel();

  await act(() => seedLocalKV({ [SEARCH_CONFIG_KEY]: JSON.stringify({ enabled: false, provider: "tinyfish" }) }));

  expect(app.screen.getByRole("switch", { name: "Allow web search" }).getAttribute("aria-checked")).toBe("false");
});

test("a change from elsewhere does not undo the key being typed", async () => {
  await renderPanel();
  app.native.answer("secret_set", null);
  app.native.answer("set_kv", null);
  await app.user.type(app.screen.getByLabelText("Search API key", { selector: "input" }), "tf-key");

  await act(() => seedLocalKV({ [SEARCH_CONFIG_KEY]: JSON.stringify({ enabled: false, provider: "tinyfish" }) }));

  expect(app.screen.getByRole("switch", { name: "Allow web search" }).getAttribute("aria-checked")).toBe("false");
  expect((app.screen.getByLabelText("Search API key", { selector: "input" }) as HTMLInputElement).value).toBe("tf-key");
  // The typed key is still saved, with the switch as it now stands.
  await wait(400);
  expect(app.native.callsTo("secret_set").at(-1)).toMatchObject({ key: "ai-api-key.search.tinyfish", value: "tf-key" });
});

test("a key the credential store refuses to keep is taken back out of the field", async () => {
  await renderPanel();
  app.native.answer("set_kv", null);
  app.native.fail("secret_set", "db/locked", "database is locked");

  await app.user.type(app.screen.getByLabelText("Search API key", { selector: "input" }), "tf-refused");
  await wait(400);

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect((app.screen.getByLabelText("Search API key", { selector: "input" }) as HTMLInputElement).value).toBe("");
});

test("a key saved with a space after it keeps the space while the reader is still typing", async () => {
  const toggle = await renderPanel();
  app.native.answer("set_kv", null);
  app.native.answer("secret_set", null);
  const field = app.screen.getByLabelText("Search API key", { selector: "input" }) as HTMLInputElement;

  // One save carries the switch and the key (typed last, so no blur saves it alone).
  await app.user.click(toggle);
  await app.user.type(field, "tf-key ");
  await wait(400);
  expect(app.native.callsTo("secret_set").at(-1)).toMatchObject({ value: "tf-key" });
  await app.user.type(field, "two");

  expect(field.value).toBe("tf-key two");
});

test("a request to test the model's connection leaves web search for the page with that button", async () => {
  // Custom takes its model by name: no catalog to download.
  await seedLocalKV({ [AI_CONFIG_KEY]: JSON.stringify({ provider: "custom", models: {} }) });
  await renderPanel();
  expect(app.screen.queryByRole("button", { name: "Test Connection" })).toBeNull();

  await act(async () => hostMaintenance.revealControl("ai-connection"));

  expect(app.screen.getByRole("button", { name: "Test Connection" })).toBeDefined();
  expect(app.screen.queryByRole("switch", { name: "Allow web search" })).toBeNull();
});
