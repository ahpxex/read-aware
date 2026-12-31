import { describe, expect, test } from "bun:test";
import type { PluginInferenceInput, PluginPageContent, PluginPagePassage } from "@read-aware/plugin-types";
import { saveTargetLanguage } from "../src/lookup";
import { isAlreadyIn, registerPageTranslation } from "../src/page-translation";
import type { DictionaryPluginContext } from "../src/types";

function fixture(kv: Record<string, unknown> = {}) {
  const documents = new Map<string, { data: unknown; bookId?: string }>();
  const requests: PluginInferenceInput[] = [];
  const revisions: number[] = [];
  let content!: PluginPageContent;
  let written!: () => Promise<void>;
  let answers = true;
  const ctx = {
    locale: "zh-Hans",
    services: {
      storage: {
        get: (key: string) => kv[key],
        set: async (key: string, value: unknown) => {
          kv[key] = value;
        },
        observeDocuments: (_query: unknown, handler: (change: { status: "ready" }) => Promise<void>) => {
          written = () => handler({ status: "ready" });
          return { dispose() {} };
        },
        collection: () => ({
          get: async (id: string) => documents.get(id) ?? null,
          put: async (id: string, data: unknown, options?: { bookId?: string }) => {
            documents.set(id, { data, bookId: options?.bookId });
          },
        }),
      },
      llm: {
        askDetailed: async (request: PluginInferenceInput) => {
          requests.push(request);
          if (!answers) throw Object.assign(new Error("no model"), { code: "ai/not-configured" });
          const value = request.readingContext!.selection!.replace(/^(\[\d+\]) (.*)$/gm, "$1 译：$2");
          return { value, attempts: [{ stopReason: "stop" }] };
        },
      },
    },
    contributions: {
      pageContents: {
        register: (registered: PluginPageContent) => {
          content = registered;
          return {
            dispose() {},
            updateState: async ({ revision }: { revision: number }) => {
              revisions.push(revision);
              return { status: "applied" };
            },
          };
        },
      },
    },
  } as unknown as DictionaryPluginContext;
  registerPageTranslation(ctx);
  const ask = (texts: string[], before?: string) =>
    content.provide({
      book: { id: "book", title: "Middlemarch" },
      passages: texts.map(
        (text, index): PluginPagePassage => ({ id: `p${index}`, text, kind: "paragraph", language: "en" }),
      ),
      ...(before ? { before } : {}),
    });
  /** Another device's documents arrive: `from` is what it has. */
  const arrive = async (from: Map<string, { data: unknown; bookId?: string }>) => {
    for (const [id, document] of from) documents.set(id, document);
    await written();
  };
  const model = (works: boolean) => {
    answers = works;
  };
  return { ctx, kv, documents, requests, revisions, content, ask, arrive, model };
}

describe("the translation on the page", () => {
  test("translates paragraph by paragraph and keeps each with its book", async () => {
    const { ask, requests, documents, kv } = fixture();
    expect(await ask(["Miss Brooke had that kind of beauty.", "She was thrown into relief."])).toEqual({
      p0: { kind: "text", text: "译：Miss Brooke had that kind of beauty.", language: "zh-Hans" },
      p1: { kind: "text", text: "译：She was thrown into relief.", language: "zh-Hans" },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.system).toContain("Simplified Chinese");
    expect([...documents.values()].map(({ bookId }) => bookId)).toEqual(["book", "book"]);
    expect((kv.translatedToday as { characters: number }).characters).toBe(63);
  });

  test("asks the model only for what it has not translated, going on from what stands before", async () => {
    const { ask, requests } = fixture();
    await ask(["One came in."]);
    const notes = await ask(["One came in.", "Two went out."], "One came in.");
    expect(Object.keys(notes).sort()).toEqual(["p0", "p1"]);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.readingContext!.selection).toBe("[1] Two went out.");
    expect(requests[1]!.prompt).toContain("译：One came in.");
    await ask(["One came in.", "Two went out."]);
    expect(requests).toHaveLength(2);
  });

  test("takes over what another device translated, also when it arrives after the page was asked for", async () => {
    const other = fixture();
    await other.ask(["One came in.", "Two went out."]);
    const { ask, arrive, model, requests, revisions } = fixture();
    model(false);
    await expect(Promise.resolve(ask(["One came in."]))).rejects.toThrow();
    await arrive(new Map());
    expect(revisions).toEqual([]);
    await arrive(other.documents);
    expect(revisions).toHaveLength(1);
    expect(Object.keys(await ask(["One came in.", "Two went out."]))).toEqual(["p0", "p1"]);
    expect(requests).toHaveLength(1);
    // Nothing is missing any more: later arrivals leave the page alone.
    await arrive(other.documents);
    expect(revisions).toHaveLength(1);
  });

  test("stops at the day's limit and says so once, until the limit is raised", async () => {
    const date = new Date();
    const stamp = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((part) => String(part).padStart(2, "0"))
      .join("-");
    const { ask, requests, content, revisions } = fixture({
      dailyLimit: 20_000,
      translatedToday: { date: stamp, characters: 20_000 },
    });
    expect((await ask(["Another paragraph."])).p0).toMatchObject({ text: expect.stringContaining("上限") });
    expect(await ask(["One more."])).toEqual({});
    expect(requests).toHaveLength(0);
    const view = await content.options!({ book: { id: "book", title: "Middlemarch" } });
    const form = view.kind === "blocks" ? view.blocks[0]! : null;
    if (form?.kind !== "form") throw new Error("The options have no form");
    await form.onSubmit({ language: "auto", limit: "none" });
    expect(revisions).toEqual([1]);
    expect(Object.keys(await ask(["One more."]))).toEqual(["p0"]);
  });

  test("asks for the page anew in another language, wherever that was chosen", async () => {
    const { ctx, revisions, ask } = fixture();
    await saveTargetLanguage(ctx, "ja");
    expect(revisions).toEqual([1]);
    expect((await ask(["Hello there."])).p0).toMatchObject({ language: "ja" });
  });

  test.each([
    ["zh-Hans", "他走进了房间。", undefined, true],
    ["zh-Hans", "他走进了房间。", "en", true],
    ["zh-Hans", "他走進了房間。", "zh-TW", false],
    ["zh-Hant", "他走進了房間。", "zh-TW", true],
    ["zh-Hans", "彼は部屋に入った。", "ja", false],
    ["zh-Hans", "He came in.", "zh", false],
    ["en", "He came in.", "en-GB", true],
    ["en", "Il entra.", "fr", false],
    ["ko", "그가 들어왔다.", undefined, true],
  ])("into %s, “%s” (%s) is there already: %p", (target, text, declared, expected) => {
    expect(isAlreadyIn(target, text, declared)).toBe(expected);
  });
});
