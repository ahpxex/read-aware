import { expect, test } from "bun:test";
import { CONTRIBUTION_CATALOG } from "@read-aware/core";
import * as registry from "../features/plugins/state/contributions";
import { registerSyncTransport } from "../platform/sync/transport-registry";
import { buildPluginContext } from "../features/plugins/runtime/plugin-context";
import { pluginUriRegistry } from "../features/plugins/lib/plugin-uri";
import { listPluginContributions, pluginContributionPage } from "./plugin-contributions";
import { hostIO } from "./host-io";
import { stampEventCause } from "../platform/domain-actor";
import type { PluginActionRegistration, PluginEventRegistration } from "@read-aware/plugin-types";

test("every current contribution point is discoverable without invoking or exposing a provider", async () => {
  let calls = 0;
  const forbidden = () => {
    calls++;
    throw Error("Provider callback must not run");
  };
  const registrars = [
    registry.registerSelectionActionContribution,
    registry.registerHeaderActionContribution,
    registry.registerContextActionContribution,
    registry.registerComposerActionContribution,
    registry.registerCommandContribution,
    registry.registerSettingsOptionsContribution,
    registry.registerSettingsPageContribution,
    registry.registerVoiceProviderContribution,
    registry.registerContentProviderContribution,
    registry.registerReaderModeContribution,
    registry.registerPageContentContribution,
    registry.registerReaderStatusContribution,
    registry.registerContentsLabelsContribution,
    registry.registerBookLabelsContribution,
    registry.registerShelfFacetContribution,
    registry.registerBlockContribution,
    registry.registerSearchSourceContribution,
    registry.registerToolContribution,
    registry.registerAgentContextProviderContribution,
    registry.registerAgentRetrievalProviderContribution,
    registry.registerMemoryCandidateProviderContribution,
    registry.registerMetadataProviderContribution,
    registry.registerThemeContribution,
    registry.registerFontContribution,
  ];
  const registrations = registrars.map((register) =>
    register({
      key: "discovery:main",
      pluginId: "discovery",
      id: "main",
      providerId: "main",
      fieldId: "main",
      label: "PRIVATE LABEL",
      pluginName: "Name",
      secret: "PRIVATE SECRET",
      places: [],
      path: "/private/path",
      run: forbidden,
      view: forbidden,
      execute: forbidden,
      resolve: forbidden,
      load: forbidden,
      synthesize: forbidden,
      provide: forbidden,
      search: forbidden,
    } as never),
  );
  const transport = registerSyncTransport("discovery", { id: "main", label: "PRIVATE LABEL", open: forbidden });
  const uriHandler = pluginUriRegistry.register({
    id: "main",
    open: forbidden,
    pluginId: "discovery",
    pluginName: "Name",
    key: "discovery:main",
  });
  try {
    const page = await listPluginContributions({ pluginId: "discovery" });
    expect(Object.keys(CONTRIBUTION_CATALOG).sort()).toEqual(page.contributions.map((item) => item.point).sort());
    expect(page.total).toBe(Object.keys(CONTRIBUTION_CATALOG).length);
    expect(calls).toBe(0);
    expect(JSON.stringify(page)).not.toMatch(/PRIVATE|secret|\/private\/|execute|synthesize|label/);
    expect(page.contributions.find((item) => item.point === "syncTransports")?.key).toBe("plugin:discovery:main");
    expect(await hostIO.listPluginContributions({ pluginId: "discovery" })).toEqual(page);
    const first = await listPluginContributions({ pluginId: "discovery", limit: 1 });
    expect(first.nextOffset).toBe(1);
    expect((await listPluginContributions({ pluginId: "discovery", point: "settingsOptions" })).contributions).toEqual([
      { pluginId: "discovery", point: "settingsOptions", key: "discovery:main" },
    ]);
    page.contributions[0]!.key = "changed";
    expect(JSON.stringify(await listPluginContributions({ pluginId: "discovery" }))).not.toContain("changed");
  } finally {
    uriHandler.dispose();
    for (const item of registrations) item.dispose();
    await transport();
  }
});

test("filters and entry budgets cannot produce broken identities or endless empty pages", () => {
  for (const query of [
    null,
    { point: "__proto__" },
    { point: "unknown" },
    { pluginId: "" },
    { offset: -1 },
    { limit: 101 },
    { invoke: true },
  ]) {
    expect(() => pluginContributionPage([], query as never)).toThrow();
  }
  const entries = Array.from({ length: 30 }, (_, i) => ({
    point: "commands" as const,
    pluginId: "bounded",
    key: `${i.toString().padStart(2, "0")}-${"x".repeat(1000)}`,
  }));
  const first = pluginContributionPage(entries, { limit: 100 });
  expect(first.contributions.length).toBeGreaterThan(0);
  expect(first.contributions.length).toBeLessThan(30);
  expect(first.nextOffset).toBe(first.contributions.length);
  const next = pluginContributionPage(entries, { offset: first.nextOffset! });
  expect(next.contributions[0]!.key).toBe(entries[first.nextOffset!]!.key);
  expect(() => pluginContributionPage([{ point: "commands", pluginId: "bad", key: "x".repeat(17000) }])).toThrow(
    "budget",
  );
});

test("a contribution is updated and withdrawn within an event, by the plugin that made it and only until it ends", async () => {
  for (const mode of ["all", "book"] as const) {
    const make = (name: string) => {
      const runtime = buildPluginContext(
        { id: name, name, version: "1", schemaVersion: 1, requires: {}, permissions: [] },
        "1",
        [],
        mode === "book" ? { mode, bookId: "book" } : { mode },
      );
      runtime.lifecycle.promote();
      return runtime;
    };
    const mine = make(`owner-${mode}`),
      other = make(`other-${mode}`);
    const command = { title: "Command", run: () => {} };
    const handle = mine.context.contributions.commands.register({ id: "command", ...command });
    const foreign = other.context.contributions.commands.register({ id: "command", ...command });
    const invalid = expect.objectContaining({ code: "plugin/invalid-cause" });
    const keys = async () =>
      (await listPluginContributions({ pluginId: `owner-${mode}` })).contributions.map((item) => item.key);
    let expired!: PluginEventRegistration<PluginActionRegistration>;
    try {
      await mine.reactions.deliver({}, stampEventCause({}), async (reaction) => {
        expired = mine.context.withEvent({ reaction }, handle);
        expect(() => mine.context.withEvent({ reaction }, foreign)).toThrow(invalid);
        await Promise.resolve();
        expect(await expired.updateState({ revision: 1, visible: true, enabled: false })).toEqual({
          status: "applied",
        });
        const added = mine.context.withEvent({ reaction }).contributions.commands.register({ id: "added", ...command });
        expect(await keys()).toHaveLength(2);
        await mine.context.withEvent({ reaction }, added).dispose();
        expect(await keys()).toHaveLength(1);
      });
      expect(() => expired.updateState({ revision: 2, visible: true, enabled: true })).toThrow(invalid);
      await expect(expired.dispose()).rejects.toMatchObject({ code: "plugin/invalid-cause" });
      expect(await keys()).toHaveLength(1);
    } finally {
      handle.dispose();
      foreign.dispose();
      for (const runtime of [mine, other]) {
        runtime.lifecycle.stop();
        await runtime.lifecycle.drainCleanups();
      }
    }
  }
});
