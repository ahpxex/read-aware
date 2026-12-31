import { expect, test } from "bun:test";
import type {
  PluginInferenceInput,
  PluginView,
  PluginViewContent,
  SelectionActionInput,
} from "@read-aware/plugin-types";
import { glanceView } from "../src/glance";
import { lookUpTerm } from "../src/lookup";
import type { DictionaryContext } from "../src/types";
import { selectedWord } from "../src/words";
import { createLiveView } from "../../../apps/web/src/features/plugins/runtime/plugin-live-view";

type Request = PluginInferenceInput & { onText?: (delta: string) => void };
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const ENTRY = "GIST: dark hours\nHEADWORD: night\nSENSE: noun | the dark part of a day\n";

function fixture(locale = "zh-Hans") {
  const collections = new Map<string, Map<string, unknown>>();
  const requests: Request[] = [];
  const published: PluginViewContent[] = [];
  const answers: { resolve(text: string): void; reject(error: unknown): void }[] = [];
  const ctx = {
    locale,
    services: {
      ui: {
        publishView: async (_: unknown, update: { view: PluginViewContent }) => {
          published.push(update.view);
          return { status: "applied" };
        },
      },
      storage: {
        get: () => undefined,
        collection: (name: string) => {
          const rows = collections.get(name) ?? new Map<string, unknown>();
          collections.set(name, rows);
          return {
            get: async (id: string) => (rows.has(id) ? { id, data: rows.get(id) } : undefined),
            put: async (id: string, value: unknown) => void rows.set(id, value),
          };
        },
      },
      llm: {
        askDetailed: (request: Request) => {
          requests.push(request);
          return new Promise((resolve, reject) => {
            request.signal?.addEventListener("abort", () => reject(new Error("aborted")));
            answers.push({
              resolve: (text) => {
                request.onText?.(text);
                resolve({ value: text, attempts: [{ stopReason: "stop" }] });
              },
              reject,
            });
          });
        },
      },
    },
  } as unknown as DictionaryContext;
  ctx.services.ui.liveView = createLiveView(() => ctx.services.ui.publishView);
  return { ctx, collections, requests, published, answers };
}
const selected = (text: string, more: Partial<SelectionActionInput> = {}): SelectionActionInput => ({
  text,
  context: `Before. ${text} After.`,
  cfiRange: null,
  chapterHref: null,
  book: { id: "book-1", title: "Probe" },
  source: "selection",
  language: "en",
  extent: text.includes(" ") ? "passage" : "phrase",
  ...more,
});
const blocks = (view: PluginViewContent | null | undefined) => {
  if (view?.kind !== "blocks") throw new Error("expected blocks");
  return view.blocks;
};
const last = <T>(items: readonly T[]): T | undefined => items[items.length - 1];

test("a word: what it means here, and nothing is saved", async () => {
  const f = fixture();
  const asked = glanceView(f.ctx, selected("night"));
  await tick();
  f.answers[0]!.resolve(ENTRY);
  const view = await asked;
  expect(blocks(view)).toEqual([
    { kind: "dictionary", entry: { headword: "night", pronunciation: undefined, gist: "dark hours", senses: [] } },
  ]);
  expect(f.collections.get("words")).toBeUndefined();
  // "Look up" on the same words has the whole entry at once.
  await tick();
  const { entry } = await lookUpTerm(f.ctx, { ...selectedWord(selected("night")), bookTitle: "Probe" });
  expect(entry.senses).toHaveLength(1);
  expect(f.requests).toHaveLength(1);
});

test("a sentence: its translation, growing as it is written", async () => {
  const f = fixture();
  const view = (await glanceView(f.ctx, selected("He had gone away. Night fell."))) as PluginView;
  expect(blocks(view)).toMatchObject([{ kind: "text", text: "稍等…" }]);
  await view.live!.subscribe({ id: "frame" });
  f.requests[0]!.onText!("[1] 他走了。\n");
  await tick();
  expect(blocks(last(f.published))).toEqual([{ kind: "text", text: "他走了。" }]);
  f.answers[0]!.resolve("[1] 他走了。\n[2] 夜幕降临。");
  await tick();
  expect(blocks(last(f.published))).toEqual([{ kind: "text", text: "他走了。夜幕降临。" }]);
});

test("nothing of a sentence the reader can read as it is, of a reply, or of whole pages", async () => {
  const f = fixture();
  expect(await glanceView(f.ctx, selected("他走了 夜幕降临了，四下无声。", { language: "zh" }))).toBeNull();
  expect(await glanceView(f.ctx, selected("He had gone.", { source: "conversation" }))).toBeNull();
  expect(await glanceView(f.ctx, selected("He had gone. ".repeat(200)))).toBeNull();
  expect(await glanceView(fixture("en").ctx, selected("He had gone away."))).toBeNull();
  expect(f.requests).toHaveLength(0);
});

test.each(["night", "He had gone away."])("%s: what is still being written stops with the selection", async (text) => {
  const f = fixture();
  const view = (await glanceView(f.ctx, selected(text))) as PluginView;
  expect(f.requests[0]!.signal!.aborted).toBe(false);
  await view.onClose!({ reason: "unmounted" });
  expect(f.requests[0]!.signal!.aborted).toBe(true);
  await tick();
  expect(f.collections.get("lookups")?.size ?? 0).toBe(0);
  expect(f.published).toEqual([]);
});

test("an entry somebody pressed for goes on without the card, and is asked for once", async () => {
  const f = fixture();
  const view = (await glanceView(f.ctx, selected("night"))) as PluginView;
  const pressed = lookUpTerm(f.ctx, { ...selectedWord(selected("night")), source: "selection", bookTitle: "Probe" });
  await tick();
  await view.onClose!({ reason: "unmounted" });
  expect(f.requests).toHaveLength(1);
  expect(f.requests[0]!.signal!.aborted).toBe(false);
  f.answers[0]!.resolve(ENTRY);
  expect((await pressed).entry.headword).toBe("night");
});

test("an entry given up is asked for anew the next time", async () => {
  const f = fixture();
  const view = (await glanceView(f.ctx, selected("night"))) as PluginView;
  await view.onClose!({ reason: "unmounted" });
  const again = glanceView(f.ctx, selected("night"));
  await tick();
  expect(f.requests).toHaveLength(2);
  f.answers[1]!.resolve(ENTRY);
  expect(blocks(await again)[0]).toMatchObject({ entry: { gist: "dark hours" } });
});

test("a failure at once is the card's to show; a later one stands under what was written", async () => {
  const f = fixture();
  const failed = glanceView(f.ctx, selected("night"));
  await tick();
  f.answers[0]!.reject(Object.assign(new Error("no key"), { code: "ai/not-configured" }));
  await expect(failed).rejects.toMatchObject({ code: "ai/not-configured" });

  const view = (await glanceView(f.ctx, selected("He had gone away. Night fell."))) as PluginView;
  await view.live!.subscribe({ id: "frame" });
  f.requests[1]!.onText!("[1] 他走了。\n");
  f.answers[1]!.reject(Object.assign(new Error("offline"), { code: "ai/network" }));
  await tick();
  expect(blocks(last(f.published))).toMatchObject([
    { kind: "text", text: "他走了。" },
    { kind: "error", code: "ai/network" },
    { kind: "actions" },
  ]);
});
