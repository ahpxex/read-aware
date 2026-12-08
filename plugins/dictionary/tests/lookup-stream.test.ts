import { expect, test } from "bun:test";
import type { PluginDictionaryEntry, PluginInferenceInput } from "@read-aware/plugin-types";
import { lookUpTerm } from "../src/lookup";
import type { DictionaryContext } from "../src/types";

const REPLY = [
  "GIST: too great to be put into words",
  "HEADWORD: ineffable",
  "SENSE: adjective | too great or extreme to be expressed in words",
  "EXAMPLE: ineffable joy",
  "",
].join("\n");

type Streamed = PluginInferenceInput & { onText?: (delta: string) => void; schema?: Record<string, unknown> };

function fixture(options: { reply?: string; stopReason?: string; structured?: unknown } = {}) {
  const documents = new Map<string, unknown>();
  const requests: Streamed[] = [];
  const pending: Array<() => void> = [];
  let held = false;
  const ctx = {
    locale: "en",
    domains: { settings: { queries: { read: async () => ({ value: true }) } } },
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
        askDetailed: async (input: Streamed) => {
          requests.push(input);
          const reply = options.reply ?? REPLY;
          // Delivered in small pieces, as a provider streams it.
          for (let index = 0; index < reply.length; index += 7) {
            if (held) await new Promise<void>((resolve) => pending.push(resolve));
            input.onText?.(reply.slice(index, index + 7));
          }
          return { value: reply, attempts: [{ stopReason: options.stopReason ?? "stop" }] };
        },
        ask: async (input: Streamed) => {
          requests.push(input);
          return options.structured;
        },
      },
    },
  } as unknown as DictionaryContext;
  return {
    ctx,
    documents,
    requests,
    hold() {
      held = true;
    },
    release() {
      held = false;
      for (const resolve of pending.splice(0)) resolve();
    },
  };
}

test("an entry streams with thinking off, its gist first, and the finished entry is cached", async () => {
  const f = fixture();
  const seen: PluginDictionaryEntry[] = [];
  const { entry } = await lookUpTerm(f.ctx, { term: "ineffable", source: "provided" }, (next) => seen.push(next));
  expect(f.requests).toHaveLength(1);
  // The user's dictionary model, or the app's Fast model while there is none.
  expect(f.requests[0]).toMatchObject({ thinking: "off", model: { choice: "lookup" } });
  expect(f.requests[0]!.schema).toBeUndefined();
  expect(f.requests[0]!.system).toContain("GIST:");
  // The first piece, "GIST: t", is already something to read.
  expect(seen[0]).toEqual({ headword: "ineffable", gist: "t", senses: [] });
  expect(seen[seen.length - 1]).toEqual(entry);
  expect(entry).toEqual({
    headword: "ineffable",
    gist: "too great to be put into words",
    senses: [
      {
        partOfSpeech: "adjective",
        definition: "too great or extreme to be expressed in words",
        examples: ["ineffable joy"],
      },
    ],
  });
  expect([...f.documents.values()]).toMatchObject([{ entry }]);
});

test("a reply that ignores the format is asked again in structured mode, also without thinking", async () => {
  const f = fixture({
    reply: '{"headword":"ineffable","senses":[{"definition":"unspeakable"}]}',
    structured: { headword: "ineffable", senses: [{ definition: "unspeakable", partOfSpeech: "adj" }] },
  });
  const { entry } = await lookUpTerm(f.ctx, { term: "ineffable", source: "provided" });
  expect(f.requests.map((request) => [request.thinking, request.model, Boolean(request.schema)])).toEqual([
    ["off", { choice: "lookup" }, false],
    ["off", { choice: "lookup" }, true],
  ]);
  expect(entry.senses).toEqual([{ partOfSpeech: "adj", definition: "unspeakable", examples: [] }]);
  expect(f.documents.size).toBe(1);
});

test("an entry cut off by the output limit fails and is not cached", async () => {
  const f = fixture({ stopReason: "length" });
  await expect(lookUpTerm(f.ctx, { term: "ineffable", source: "provided" })).rejects.toMatchObject({
    code: "ai/unknown",
  });
  expect(f.documents.size).toBe(0);
});

test("a second lookup of an entry being written joins it and catches up on what was written", async () => {
  const f = fixture();
  f.hold();
  const first: PluginDictionaryEntry[] = [];
  const second: PluginDictionaryEntry[] = [];
  const a = lookUpTerm(f.ctx, { term: "ineffable", source: "provided" }, (entry) => first.push(entry));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const b = lookUpTerm(f.ctx, { term: "ineffable", source: "provided" }, (entry) => second.push(entry));
  await new Promise((resolve) => setTimeout(resolve, 0));
  f.release();
  const [resultA, resultB] = await Promise.all([a, b]);
  expect(f.requests).toHaveLength(1);
  expect(resultB).toEqual(resultA);
  expect(second[second.length - 1]).toEqual(resultA.entry);
  // Once finished, the next lookup is a cache hit, not another request.
  await lookUpTerm(f.ctx, { term: "ineffable", source: "provided" });
  expect(f.requests).toHaveLength(1);
});
