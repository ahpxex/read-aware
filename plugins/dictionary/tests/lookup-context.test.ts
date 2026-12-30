import { expect, test } from "bun:test";
import { LANGUAGE_NAME_BY_VALUE, LANGUAGE_OPTIONS, LANGUAGE_VALUE_BY_NAME } from "../src/languages";
import { lookUpTerm, lookupCacheId } from "../src/lookup";
import { TRANSLATED_LOCALES } from "../src/strings";
import type { PluginInferenceInput } from "@read-aware/plugin-types";
import type { DictionaryContext } from "../src/types";

const entry = { headword: "SELECTION_947", senses: [{ definition: "A controlled definition" }] };
const REPLY = "GIST: controlled\nSENSE: noun | A controlled definition\n";
function fixture() {
  const documents = new Map<string, unknown>();
  type Request = Parameters<DictionaryContext["services"]["llm"]["ask"]>[0];
  const requests: Request[] = [];
  let failure: Error | undefined;
  const ctx = {
    locale: "en",
    services: {
      storage: {
        get: () => undefined,
        collection: () => ({
          get: async (id: string) => (documents.has(id) ? { data: documents.get(id) } : undefined),
          put: async (id: string, value: unknown) => {
            documents.set(id, value);
          },
        }),
      },
      llm: {
        askDetailed: async (input: PluginInferenceInput & { onText?: (delta: string) => void }) => {
          requests.push(input as Request);
          if (failure) throw failure;
          input.onText?.(REPLY);
          return { value: REPLY, attempts: [{ stopReason: "stop" }] };
        },
        ask: async (input: Request) => {
          requests.push(input);
          if (failure) throw failure;
          return entry;
        },
      },
    },
  } as unknown as DictionaryContext;
  return {
    ctx,
    documents,
    requests,
    fail(error: Error) {
      failure = error;
    },
  };
}
const input = { term: "SELECTION_947", source: "selection" as const, context: "PASSAGE_628", bookTitle: "Probe" };

test("selected text and surrounding passage travel only in structured host fields", async () => {
  const f = fixture();
  await lookUpTerm(f.ctx, input);
  const request = f.requests[0]!;
  expect(request.readingContext).toEqual({
    selection: input.term,
    surrounding: input.context,
    required: ["selection", "surrounding"],
  });
  const unstructured = JSON.stringify([request.prompt, request.system, request.schema]);
  expect(unstructured).not.toContain(input.term);
  expect(unstructured).not.toContain(input.context);
});

test("the same word without a passage is its own entry", async () => {
  const f = fixture();
  await lookUpTerm(f.ctx, { ...input, context: "  " });
  expect(f.requests[0]!.readingContext).toEqual({
    selection: input.term,
    surrounding: undefined,
    required: ["selection"],
  });
  expect(f.documents.has(lookupCacheId(input.term, "English", input.context, "Probe"))).toBe(false);
  expect(f.documents.has(lookupCacheId(input.term, "English", undefined, "Probe"))).toBe(true);
});

test("an entry that is kept is read again without inference", async () => {
  const f = fixture();
  const first = await lookUpTerm(f.ctx, input);
  f.fail(Error("Inference must not run"));
  expect(await lookUpTerm(f.ctx, input)).toEqual(first);
  expect(f.requests).toHaveLength(1);
});

test("every language of the picker names itself to the model, and the app's own is the default", async () => {
  for (const { value } of LANGUAGE_OPTIONS) {
    if (value === "auto") continue;
    const name = LANGUAGE_NAME_BY_VALUE[value];
    expect(LANGUAGE_VALUE_BY_NAME[name]).toBe(value);
    const f = fixture();
    (f.ctx as { locale: string }).locale = value;
    expect((await lookUpTerm(f.ctx, input)).language).toBe(name);
    expect(f.requests[0]!.prompt).toContain(`in ${name}.`);
    expect(f.requests[0]!.system).toContain(name);
  }
  // Each app language can be explained in, so none falls back to English on "auto".
  const offered: string[] = LANGUAGE_OPTIONS.map((option) => option.value);
  expect(offered.sort()).toEqual(["auto", "en", ...TRANSLATED_LOCALES].sort());
});

test("a refused request does not write a misleading cache entry", async () => {
  const f = fixture();
  f.fail(Error("ai/invalid-reading-context"));
  await expect(lookUpTerm(f.ctx, input)).rejects.toThrow("ai/invalid-reading-context");
  expect(f.documents.size).toBe(0);
});

test("a typed word travels in the prompt, its passage in the structured field", async () => {
  const f = fixture();
  await lookUpTerm(f.ctx, { ...input, source: "provided" });
  expect(f.requests[0]!.prompt).toContain(input.term);
  expect(f.requests[0]!.readingContext).toEqual({
    selection: undefined,
    surrounding: input.context,
    required: ["surrounding"],
  });
});
