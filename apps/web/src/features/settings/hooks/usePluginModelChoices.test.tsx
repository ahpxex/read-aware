/**
 * A plugin's model choices as the desktop app saves them:
 * `usePluginModelChoices` over the AI connection record in the device-local
 * store (`platform/local-store`), with only the native store answered. What
 * the hook shows is what the store holds, a refused save included.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { useState } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { AI_CONFIG_KEY } from "@/features/ai";
import { flushLocalKV } from "@/platform/local-store";
import { usePluginModelChoices } from "./usePluginModelChoices";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  await seedLocalKV({
    [AI_CONFIG_KEY]: JSON.stringify({
      provider: "openai",
      models: { openai: { model: "gpt-5", fastModel: "gpt-5-mini" } },
    }),
  });
});
afterEach(async () => {
  await flushLocalKV().catch(() => {
    // A test's refused write already failed where the test looked at it.
  });
  await app.cleanup();
});

/** The row's own shape: a free-text id commits on blur, then the row clears its draft. */
function DigestChoice() {
  const choices = usePluginModelChoices("summarizer");
  const [, setDraft] = useState<string | null>("gpt-refused");
  return (
    <>
      <p>{`Digest model: ${choices.pick("digest") ?? "follows the fast model"}`}</p>
      <button
        type="button"
        onClick={() => {
          choices.choose("digest", "gpt-refused");
          setDraft(null);
        }}
      >
        Save the digest model
      </button>
    </>
  );
}

test("a pick the store refuses goes back to what the store holds", async () => {
  await app.render(<DigestChoice />);
  app.screen.getByText("Digest model: follows the fast model");
  app.native.fail("set_kv", "db/locked", "database is locked");
  app.native.fail("set_kv_batch", "db/locked", "database is locked");

  await app.user.click(app.screen.getByRole("button", { name: "Save the digest model" }));

  await app.screen.findByText("Digest model: follows the fast model");
  // Once the refusal has landed, the refused id is not shown as saved.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(app.screen.queryByText("Digest model: gpt-refused")).toBeNull();
});

test("a pick the store keeps shows", async () => {
  app.native.answer("set_kv", null);
  await app.render(<DigestChoice />);

  await app.user.click(app.screen.getByRole("button", { name: "Save the digest model" }));

  await app.screen.findByText("Digest model: gpt-refused");
});
