/**
 * A plugin's model choice on its settings page, over the AI connection record
 * in the device-local store: following the app's model until the reader wants
 * another, and what a free-text id commits. Only the native store answers.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { AI_CONFIG_KEY } from "@/features/ai";
import type { InstalledPlugin } from "@/features/plugins";
import { flushLocalKV } from "@/platform/local-store";
import { PluginModelGroup } from "./PluginModelGroup";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("set_kv", null);
});
afterEach(async () => {
  await flushLocalKV();
  await app.cleanup();
});

const plugin = {
  enabled: true,
  manifest: {
    id: "summarizer",
    name: "Summarizer",
    version: "1.0.0",
    schemaVersion: 1,
    modelChoices: [{ id: "digest", role: "fast", label: "Digest model" }],
  },
} as unknown as InstalledPlugin;
const connected = (models: object) =>
  seedLocalKV({ [AI_CONFIG_KEY]: JSON.stringify({ provider: "custom", models: { custom: models } }) });
const separate = () => app.screen.getByRole<HTMLInputElement>("switch", { name: "Use a separate model" });
const model = () => app.screen.getByRole<HTMLInputElement>("textbox", { name: "Model" });

test("a choice follows the app's model, and a separate one starts from it", async () => {
  await connected({ model: "big", fastModel: "small" });
  await app.render(<PluginModelGroup plugin={plugin} />);
  expect(app.screen.getByText("Uses the app's Fast model: small")).toBeDefined();
  await app.user.click(separate());
  expect(model().value).toBe("small");

  await app.user.clear(model());
  await app.user.type(model(), " mine ");
  await app.user.tab();
  expect(model().value).toBe("mine");
  // An emptied id is no model: back to following the app's.
  await app.user.clear(model());
  await app.user.tab();
  expect(await app.screen.findByText("Uses the app's Fast model: small")).toBeDefined();
});

test("without an app model there is nothing to follow or to start from", async () => {
  await connected({});
  await app.render(<PluginModelGroup plugin={plugin} />);
  expect(app.screen.getByText("Choose a model in Settings → AI first.")).toBeDefined();
  expect(separate().hasAttribute("disabled") || separate().getAttribute("aria-disabled") === "true").toBe(true);
});

test("without a connection the page leads to the AI settings", async () => {
  await seedLocalKV({ [AI_CONFIG_KEY]: null });
  await app.render(<PluginModelGroup plugin={plugin} />);
  expect(app.screen.getByText("Set up AI to choose the model this plugin uses.")).toBeDefined();
  expect(app.screen.getByRole("button", { name: "Open AI settings" })).toBeDefined();
});
