/**
 * `createModelLookup` resolves any model id of the account, for host features
 * that route a request to a model other than the two role models.
 */
import { afterEach, expect, test } from "bun:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import { createModelLookup, createModelResolver, type CustomOpenAIAccount } from "./accounts";
import { CUSTOM_OPENAI_PROVIDER_ID } from "./custom-openai";
import { setModelCatalogReader } from "./registry";

afterEach(() => setModelCatalogReader(() => []));

test("a custom endpoint serves ids beyond its two role models", () => {
  const account: CustomOpenAIAccount = {
    kind: "api-key",
    provider: CUSTOM_OPENAI_PROVIDER_ID,
    apiKey: "k",
    baseUrl: "https://gateway.example/v1/",
    api: "openai-completions",
  };
  const lookup = createModelLookup(account, ["role-model"]);
  const chosen = lookup("chosen-model");
  expect(chosen).toMatchObject({
    id: "chosen-model",
    provider: CUSTOM_OPENAI_PROVIDER_ID,
    api: "openai-completions",
    baseUrl: lookup("role-model").baseUrl,
  });
  expect(createModelResolver(account, { smart: "role-model", fast: "role-model" })("fast").id).toBe("role-model");
});

test("the subscription resolves every catalogued subscription model", () => {
  const lookup = createModelLookup({ kind: "readaware", baseUrl: "https://relay.example/v1/ai", session: "s" }, [
    "deepseek-v4-flash",
  ]);
  expect(lookup("deepseek-v4-pro")).toMatchObject({ id: "deepseek-v4-pro", provider: CUSTOM_OPENAI_PROVIDER_ID });
});

test("a catalogued id keeps its capabilities; an unknown one claims none", () => {
  const catalogued = { id: "known", name: "Known", provider: "openai", reasoning: true } as Model<Api>;
  setModelCatalogReader((provider) => (provider === "openai" ? [catalogued] : []));
  const lookup = createModelLookup({ kind: "api-key", provider: "openai", apiKey: "k" }, []);
  expect(lookup("known")).toMatchObject({ id: "known", reasoning: true });
  expect(lookup("unlisted")).toMatchObject({ id: "unlisted", provider: "openai", reasoning: false });
  expect(() => lookup(" ")).toThrow("No model selected");
});
