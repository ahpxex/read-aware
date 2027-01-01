import { expect, spyOn, test } from "bun:test";
import { AppError } from "@read-aware/core";
import type { CatalogState } from "@read-aware/agent";
import { modelCatalog } from "@/features/ai/lib/model-catalog";
import { checkOperationAvailability } from "@/services/operation-availability";
import { createSettingsPort } from "@/features/ai/agent/ports/settings-port";

test("cached model metadata is paged without private selection or network", async () => {
  let state: CatalogState = {
    refreshing: false,
    checkedAt: 123,
    models: Array.from({ length: 3 }, (_, index) => ({
      id: `m${index}`,
      name: `Model ${index}`,
      provider: "openai",
      api: "openai-responses",
      baseUrl: "PRIVATE-ENDPOINT",
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 1000,
      maxTokens: 100,
      cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      headers: { Authorization: "PRIVATE" },
    })),
  };
  const snapshot = spyOn(modelCatalog, "getSnapshot").mockImplementation(() => state);
  const refresh = spyOn(modelCatalog, "refresh").mockResolvedValue();
  const settings = createSettingsPort();
  try {
    const first = await settings.getModelCatalog({ provider: "openai", limit: 2 });
    expect(first.nextOffset).toBe(2);
    expect(first.total).toBe(3);
    expect(JSON.stringify(first)).not.toMatch(/PRIVATE|baseUrl|headers|cost/);
    expect(first.models[0]).toMatchObject({ input: ["text", "image"], contextWindow: 1000, maxOutputTokens: 100 });
    const second = await settings.getModelCatalog({ provider: "openai", offset: 2, revision: first.revision });
    expect(second.models.map((model) => model.id)).toEqual(["m2"]);
    expect(second.nextOffset).toBeNull();
    state = { ...state, refreshing: true };
    await expect(
      settings.getModelCatalog({ provider: "openai", offset: 2, revision: first.revision }),
    ).rejects.toMatchObject({ code: "settings/options-stale" });
    await expect(settings.getModelCatalog({ provider: "custom" })).rejects.toMatchObject({
      code: "settings/options-invalid",
    });
    expect(refresh).not.toHaveBeenCalled();
  } finally {
    snapshot.mockRestore();
    refresh.mockRestore();
  }
});

test("explicit refresh shares host work, returns final cache metadata, and rejects stale-cache failures", async () => {
  let state: CatalogState = { models: [], refreshing: false };
  const snapshot = spyOn(modelCatalog, "getSnapshot").mockImplementation(() => state);
  const gate = Promise.withResolvers<void>();
  let fail = false;
  const refresh = spyOn(modelCatalog, "refresh").mockImplementation(async (provider, force) => {
    expect(provider).toBe("openai");
    expect(force).toBe(true);
    await gate.promise;
    state = {
      models: [],
      refreshing: false,
      checkedAt: 456,
      ...(fail ? { error: new AppError("ai/network", "PRIVATE") } : {}),
    };
  });
  const settings = createSettingsPort();
  try {
    const run = settings.refreshModelCatalog;
    const query = (provider = "openai") =>
      checkOperationAvailability({ operation: "settings.refreshModelCatalog", provider });
    expect(await query("custom")).toMatchObject({
      state: "unavailable",
      conditions: [
        { kind: "permission", state: "satisfied", reason: "authorized" },
        {
          reason: "catalog-provider-unsupported",
          kind: "provider",
          state: "unavailable",
          errorCode: "settings/options-invalid",
        },
      ],
    });
    expect(await query()).toMatchObject({ state: "unknown", remoteChecked: false });
    state = { ...state, refreshing: true };
    expect((await query()).conditions).toContainEqual({
      kind: "capacity",
      state: "satisfied",
      reason: "catalog-refresh-shared",
    });
    expect(refresh).not.toHaveBeenCalled();

    const abort = new AbortController();
    const waiting = run("openai", abort.signal);
    abort.abort();
    // The download is the whole app's, so it goes on; its caller is told once it ends.
    gate.resolve();
    await expect(waiting).rejects.toThrow();
    await Bun.sleep(0);
    expect((await run("openai")).checkedAt).toBe(456);
    fail = true;
    await expect(run("openai")).rejects.toMatchObject({ code: "ai/network" });
    const cached = await settings.getModelCatalog({ provider: "openai" });
    expect(cached.errorCode).toBe("ai/network");
    expect(JSON.stringify(cached)).not.toContain("PRIVATE");
    const before = refresh.mock.calls.length;
    await expect((async () => run("openai", abort.signal))()).rejects.toThrow();
    expect(refresh.mock.calls.length).toBe(before);
  } finally {
    gate.resolve();
    snapshot.mockRestore();
    refresh.mockRestore();
  }
});
